import { type CidString, l, type RecordKeyString } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import { RecordResolutionError, WriteRejectedError } from "../errors.js";
import { type BuildContext, describeWrittenRepo, startCall } from "../internal/build-context.js";
import { recordTarget } from "../internal/delete-record.js";
import { describeError } from "../internal/describe.js";
import { strictObject } from "../internal/input.js";
import { type PreparedRecord, prepareUpdate } from "../internal/prepare-record.js";
import {
  assertRecordUriOfType,
  parseRecordUri,
  readRecord,
  type StoredRecord,
} from "../internal/resolve-record-ref.js";
import type { Slot } from "../internal/slots.js";
import { type SubmitOptions, submitWrites } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The `maxLength` of the lexicon's `items`. Used to reject a full Collection before uploading blobs
 * or resolving references; validating the updated record against the lexicon still decides validity.
 */
export const MAX_COLLECTION_ITEMS = 1000;

/**
 * The Collection an update or item operation modifies: `{ uri, cid? }`.
 *
 * @remarks
 * Pass `{ uri: created.uri, cid: created.cid }` rather than the whole result of
 * {@link createCollection}, which carries extra fields the strict input check rejects. When `cid`
 * is given, the SDK verifies the stored Collection still has that CID before uploading blobs and
 * again before writing, failing with {@link WriteRejectedError} (`code: "InvalidSwap"`) if it
 * changed. A change that lands during the uploads is therefore found after the blobs are uploaded;
 * uploaded blobs are not rolled back (see {@link uploadBlob}). A stale `cid` fails the same way on
 * every call: pass the Collection's current CID, or leave `cid` out.
 */
export interface CollectionTarget {
  /**
   * The URI of the `org.hypercerts.collection` record (`at://<did>/org.hypercerts.collection/<rkey>`),
   * in the repository written to (the signed-in account's own repository, or `{ repo }` for an
   * organization).
   */
  uri: string;
  /**
   * The CID the Collection must still have for the change to apply. When given, a mismatch fails
   * with {@link WriteRejectedError} (`code: "InvalidSwap"`) and nothing is written. Absent: the
   * SDK reads the current version and guards the write against concurrent changes since that read.
   * Calling again with a `cid` that is already stale fails again; use the current CID or none.
   */
  cid?: string | undefined;
}

/**
 * Checks before any request that `uri` names a Collection in the repository `build` writes to, and
 * returns its record key.
 *
 * Throws `TypeError` for a malformed URI, another collection NSID, or another repository's DID.
 */
export function parseOwnCollectionUri(
  build: BuildContext,
  field: string,
  noun: string,
  uri: string,
): RecordKeyString {
  const parsed = parseRecordUri(uri, build.operation);
  assertRecordUriOfType(
    build.operation,
    `${field}.uri`,
    uri,
    [collection.main.$type],
    `it must be of type ${collection.main.$type}`,
  );
  if (parsed.did !== build.did) {
    throw new TypeError(
      `${build.operation}: ${field}.uri is in the repository of ${parsed.did}, but this operation writes to ${describeWrittenRepo(build)} and changes only that repository's own ${noun}s: ${uri}.`,
    );
  }
  return parsed.rkey;
}

/**
 * Validates a stored `org.hypercerts.collection` record against its lexicon and runs an optional
 * operation-specific check (for example verifying `type === "project"`).
 *
 * Throws {@link RecordResolutionError} (`reason: "invalid"`) when the stored record is not a valid
 * Collection, so the SDK never overwrites a record it cannot read safely.
 */
export function validateStoredCollection(
  build: BuildContext,
  noun: string,
  stored: StoredRecord,
  check?: (current: collection.Main, uri: string) => void,
): collection.Main {
  const { uri } = stored.ref;
  const current = collection.main.safeValidate(stored.value);
  if (!current.success) {
    throw new RecordResolutionError(
      `${build.operation}: the ${noun} ${uri} is not a valid ${collection.main.$type} record (${describeError(current.reason)}), so the SDK does not change it. No record was written.`,
      { target: uri, reason: "invalid" },
      { cause: current.reason },
    );
  }
  check?.(current.value, uri);
  return current.value;
}

/**
 * Fails before writing when the caller passed an expected `cid` that does not match the stored
 * Collection's CID. Throws {@link WriteRejectedError} (`status: 400`, `code: "InvalidSwap"`) with an
 * empty `attempted` list, matching the PDS refusal when `swapRecord` is stale. The operations read
 * the Collection again after their uploads, so this can run after blobs were uploaded;
 * `afterUploads` is true for that read, and the message then says the uploads are not rolled back.
 */
export function assertExpectedCid(
  build: BuildContext,
  noun: string,
  stored: StoredRecord,
  expectedCid: CidString | undefined,
  afterUploads = false,
): void {
  if (expectedCid === undefined || stored.ref.cid === expectedCid) return;
  const outcome = afterUploads
    ? "so nothing was written (blobs uploaded earlier in this call are not rolled back)."
    : "so nothing was written.";
  throw new WriteRejectedError(
    `${build.operation}: the ${noun} ${stored.ref.uri} no longer has the version (CID ${expectedCid}) that was given (current CID is ${stored.ref.cid}), ${outcome} The SDK neither retries nor merges. Read the ${noun} afresh and call again with its current CID, or without a CID.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}

/**
 * Fails before writing when appending `addingCount` items would exceed the lexicon's 1,000-item
 * limit. The operations check on their first read, before any upload, and again on their second
 * read, after uploads, so blobs may already be uploaded when the second check fails.
 */
export function assertCollectionCapacity(
  build: BuildContext,
  noun: string,
  uri: string,
  currentCount: number,
  addingCount: number,
): void {
  if (currentCount + addingCount <= MAX_COLLECTION_ITEMS) return;
  const detail =
    addingCount === 1
      ? `already lists ${currentCount} items, the most a ${noun} can hold (${MAX_COLLECTION_ITEMS})`
      : `lists ${currentCount} items and adding ${addingCount} would reach ${currentCount + addingCount}, above the most a ${noun} can hold (${MAX_COLLECTION_ITEMS})`;
  throw new Error(`${build.operation}: the ${noun} ${uri} ${detail}. No record was written.`);
}

/**
 * Chooses which of the planned entries to append to `current`, for the operations that take a
 * `deduplicate` option. With it (the default of the operations), an entry that points at an existing
 * record is skipped when its URI is already an item of `current` or an earlier entry has the same
 * URI (the first is kept). The URIs are compared as strings, and no record is read. An entry that
 * creates a record is never skipped. `skipped` counts the entries left out.
 */
export function selectItemsToAdd<T extends { readonly slot: Slot }>(
  planned: readonly T[],
  current: collection.Main,
  deduplicate: boolean,
): { readonly toAdd: readonly T[]; readonly skipped: number } {
  if (!deduplicate) return { toAdd: planned, skipped: 0 };
  const seen = new Set((current.items ?? []).map((item) => item.itemIdentifier.uri as string));
  const toAdd: T[] = [];
  let skipped = 0;
  for (const entry of planned) {
    if (entry.slot.choice.kind === "existing") {
      if (seen.has(entry.slot.choice.uri)) {
        skipped++;
        continue;
      }
      seen.add(entry.slot.choice.uri);
    }
    toAdd.push(entry);
  }
  return { toAdd, skipped };
}

/** Non-empty array schema for Collection item batch operations. */
export function nonEmptyItems<T>(item: l.Validator<T>) {
  return l.refine(l.array(item), {
    check: (items: readonly T[]) => items.length > 0,
    message: "must contain at least one item",
  });
}

/** Strict input schema with a `collection: { uri, cid? }` target plus operation-specific fields. */
export function collectionMutationSchema<const TShape extends Record<string, l.Validator>>(
  fields: TShape,
) {
  return strictObject({ collection: recordTarget, ...fields });
}

/** Validated Collection target after input schema parsing: `cid`, when present, is a CID. */
export interface ParsedCollectionTarget {
  readonly uri: string;
  readonly cid?: CidString | undefined;
}

/** Context handed to a Collection mutation handler after auth, input and URI checks pass. */
export interface CollectionCall<T> {
  readonly build: BuildContext;
  readonly parsed: T;
  readonly rkey: RecordKeyString;
}

/** Operation name and validated input schema for a Collection mutation. */
export interface CollectionSpec<TParsed> {
  readonly operation: string;
  readonly schema: l.Schema<TParsed>;
}

/**
 * Starts a Collection mutation call: checks auth/repo setup, validates `input` against
 * `spec.schema`, and checks that `input.collection.uri` names an `org.hypercerts.collection`
 * record in the written repo.
 */
export function startCollection<TParsed extends { collection: ParsedCollectionTarget }>(
  context: SDKContext,
  spec: CollectionSpec<TParsed>,
  input: unknown,
  options?: WriteOptions,
): CollectionCall<TParsed> {
  const { build, parsed } = startCall(context, spec.operation, spec.schema, input, options);
  const rkey = parseOwnCollectionUri(
    build,
    "input.collection",
    "Collection",
    parsed.collection.uri,
  );
  return { build, parsed, rkey };
}

/**
 * Reads the target Collection, validates it against `org.hypercerts.collection`, and enforces
 * `target.cid` when the caller supplied one. `afterUploads` is true for the read after the
 * operation's uploads.
 */
export async function readOwnCollection(
  build: BuildContext,
  target: ParsedCollectionTarget,
  afterUploads = false,
): Promise<{ stored: StoredRecord; current: collection.Main }> {
  const stored = await readRecord(build.context, target.uri, build.operation);
  const current = validateStoredCollection(build, "Collection", stored);
  assertExpectedCid(build, "Collection", stored, target.cid, afterUploads);
  return { stored, current };
}

/**
 * Prepares the updated Collection record under `rkey` and submits it together with any `creates`
 * (guarded by `swapRecord` for update-only calls, or `swapCommit` when creating records too).
 * `retry` is passed on to {@link submitWrites}: an operation whose repeat is safe says so there, so
 * its unknown-outcome message does not warn that a second call would apply the change again.
 */
export async function submitCollectionUpdate(
  build: BuildContext,
  nextRecord: Omit<collection.Main, "$type">,
  rkey: RecordKeyString,
  swapRecord: CidString,
  creates: readonly PreparedRecord[] = [],
  swapCommit?: CidString | undefined,
  retry?: Pick<SubmitOptions, "retrySafe" | "retrySafeReason">,
): Promise<PreparedRecord> {
  const updated = await prepareCollectionUpdate(build, "Collection", nextRecord, rkey);
  await submitWrites(build, creates, {
    updates: [{ record: updated, swapRecord, noun: "Collection" }],
    swapCommit,
    ...retry,
  });
  return updated;
}

/**
 * Validates and prepares an updated `org.hypercerts.collection` record under its existing `rkey`.
 * Wraps lexicon validation failures in `TypeError` stating that no record was written.
 */
export async function prepareCollectionUpdate(
  build: BuildContext,
  noun: string,
  record: Omit<collection.Main, "$type">,
  rkey: RecordKeyString,
): Promise<PreparedRecord> {
  try {
    return await prepareUpdate(build.did, collection.main, record, rkey);
  } catch (error) {
    throw new TypeError(
      `${build.operation}: the updated ${noun} is not a valid ${collection.main.$type} record: ${describeError(error)}. No record was written.`,
      { cause: error },
    );
  }
}
