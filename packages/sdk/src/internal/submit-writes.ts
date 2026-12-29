import type { CidString } from "@atproto/lex";
import type { BuildContext } from "./build-context.js";
import type { PreparedRecord } from "./prepare-record.js";
import type { CommitGuard, DeleteTarget, PlannedDelete, PlannedUpdate } from "./write-target.js";

/** What a request writes besides the records it creates. */
export interface SubmitOptions {
  readonly deletes?: readonly PlannedDelete[];
  /**
   * Existing records to replace with a new full value, written after the creates in the same
   * commit. Each is prepared with the record key it already has (see `prepareRecord`).
   */
  readonly updates?: readonly PlannedUpdate[];
  /**
   * The CID of the repo's head commit as the call read it (see `WriteTarget.readHead`). The PDS (or
   * CGS) rejects the whole request with `InvalidSwap` if the repo has a newer commit by then. Set it
   * when an update is based on a record the call read and the request also creates records, because
   * `applyWrites` has no per-record check. For a request that is one update, give that update's
   * `swapRecord` instead (both targets send it as `putRecord`). Get it with
   * `readCommitGuard`, which leaves it out for a group's repo, where it would fail on any member's
   * write. Absent: the commit the caller passed in `WriteOptions.swapCommit`
   * (`BuildContext.swapCommit`), if any.
   */
  readonly swapCommit?: CidString | undefined;
  /**
   * Whether calling again after an unknown outcome cannot duplicate records: either every record has
   * a key the input decided and the caller checks none exists before sending, or the caller reads a
   * record with a fixed key before every attempt, which a first attempt that succeeded would have
   * created, and gives `retrySafeReason`. Only changes the advice in the error message.
   */
  readonly retrySafe?: boolean;
  /**
   * With `retrySafe`, why calling again is safe when that is not "every record has a fixed key". It
   * completes the sentence "calling <operation> again is safe: ...", so it must read as a clause
   * without a final period. Absent: the message says every record has a fixed key.
   */
  readonly retrySafeReason?: string;
  /**
   * The top-level record created at the caller-supplied `rkey`. Used after an unknown batch outcome
   * to report a key another writer took as {@link RecordAlreadyExistsError} when the stored CID
   * differs from the one this call computed.
   */
  readonly suppliedKey?: PreparedRecord | undefined;
}

/**
 * The most writes one `applyWrites` request may hold. The reference PDS (`@atproto/pds`, checked in
 * 0.5.34 and 0.5.44) rejects a request with more with HTTP 400 "Too many writes. Max: 200"; the
 * lexicon states no limit. CGS's own `applyWrites` lexicon sets `maxLength: 200` and rejects more
 * the same way.
 */
const MAX_WRITES_PER_REQUEST = 200;

/**
 * Fails before anything is uploaded or written when a call would write more records than one
 * `applyWrites` request may hold.
 *
 * The SDK never splits a call into several requests: the records reference each other
 * and are committed together or not at all, which several requests could not guarantee.
 *
 * Throws TypeError, so the caller learns to shrink the input and that nothing was written.
 */
export function assertWithinWriteLimit(operation: string, count: number): void {
  if (count <= MAX_WRITES_PER_REQUEST) return;
  throw new TypeError(
    `${operation}: this call would write ${count} records, but one write holds at most ${MAX_WRITES_PER_REQUEST}. Nothing was written. Create some records first and pass them as { uri }.`,
  );
}

/**
 * The head commit the call's write must still be at, or undefined when no commit guard applies:
 * `build.swapCommit` when the caller passed one (so the SDK reads none), else the target's current
 * head when it guards with it (`WriteTarget.guardsWithHead`: the account's own repo, not the
 * Certified Group Service's, whose repo any member writes, so a head guard would fail on someone
 * else's write; reading it would also add a request that can fail).
 *
 * Throws RecordResolutionError when the head must be read and cannot be.
 */
export async function readHeadGuard(build: BuildContext): Promise<CidString | undefined> {
  if (build.swapCommit !== undefined) return build.swapCommit;
  return build.target.guardsWithHead ? build.target.readHead() : undefined;
}

/**
 * The head commit to pass as `SubmitOptions.swapCommit` for a call that updates a record it read and
 * also creates `created` records, or undefined when no commit guard applies. Call it before the
 * record is read again, as `WriteTarget.readHead` explains.
 *
 * Nothing is created: the SDK adds no commit guard (the update's own `swapRecord` is the guard, and
 * other writes to the account must not fail it); only the caller's `swapCommit`, if any, is used.
 * Otherwise see {@link readHeadGuard}.
 *
 * Throws RecordResolutionError when the head cannot be read.
 */
export async function readCommitGuard(
  build: BuildContext,
  created: ReadonlyMap<unknown, unknown>,
): Promise<CidString | undefined> {
  return created.size === 0 ? build.swapCommit : readHeadGuard(build);
}

// The commit a write request is conditional on: the one the operation chose, else the caller's.
// `fromCaller` lets an `InvalidSwap` message tell the caller that the commit it passed is stale.
function commitGuardOf(build: BuildContext, chosen?: CidString): CommitGuard {
  const swapCommit = chosen ?? build.swapCommit;
  return {
    swapCommit,
    swapCommitFromCaller: swapCommit !== undefined && swapCommit === build.swapCommit,
  };
}

/**
 * Creates all `records` in the target's repo, and replaces the records in `options.updates`, as one
 * `WritePlan` (applied as a single commit: every write happens or none does).
 * For the boundaries, see `pdsTarget` and `cgsTarget`.
 *
 * Throws WriteRejectedError, WriteOutcomeUnknownError or WriteResultMismatchError. `build.operation`
 * names the public function for the message.
 */
export function submitWrites(
  build: BuildContext,
  records: readonly PreparedRecord[],
  options: SubmitOptions = {},
): Promise<void> {
  if (options.deletes?.length) {
    assertWithinWriteLimit(
      build.operation,
      records.length + (options.updates?.length ?? 0) + options.deletes.length,
    );
    if (!options.swapCommit && !build.swapCommit)
      throw new Error("Batch deletion requires a commit guard.");
  }
  return build.target.submit({
    creates: records,
    deletes: options.deletes,
    updates: options.updates ?? [],
    createOnly: false,
    ...commitGuardOf(build, options.swapCommit),
    retrySafe: options.retrySafe,
    retrySafeReason: options.retrySafeReason,
    suppliedKey: options.suppliedKey,
  });
}

/**
 * Creates one record at a record key that its lexicon fixes or its data decides, only if there is
 * no record at that key yet (see `fixedRecordKey`, and a kind's `recordKey`). Unlike
 * `submitWrites`, calling again after an unknown outcome is safe by default: a repeat either
 * creates the record or is refused because it exists. Pass `retrySafe: false` when the caller's
 * operation is not safe to repeat even so: the singleton upserts (`updateProfile`,
 * `updateOrganization`) would read a record the first attempt created and apply their patch to it
 * again, so their unknown-outcome advice must not say a retry is safe. Pass `retrySafeReason` when
 * retry safety comes from a caller-supplied `rkey` instead of a fixed key, so the advice names that
 * key rather than a fixed key. For the boundaries, see `pdsTarget`.
 *
 * Throws RecordAlreadyExistsError when the key is taken, and otherwise WriteRejectedError,
 * WriteOutcomeUnknownError or WriteResultMismatchError.
 */
export function submitCreateOnly(
  build: BuildContext,
  record: PreparedRecord,
  options?: { readonly retrySafe?: boolean; readonly retrySafeReason?: string | undefined },
): Promise<void> {
  return build.target.submit({
    creates: [record],
    updates: [],
    createOnly: true,
    ...commitGuardOf(build),
    retrySafe: options?.retrySafe,
    retrySafeReason: options?.retrySafeReason,
  });
}

/**
 * Deletes one record from the target's repo, only if it still has `target.cid` when the caller gave
 * the CID, and only if the repo is still at `build.swapCommit` when the caller gave one. For the
 * boundaries, see `pdsTarget`.
 *
 * Throws WriteRejectedError (with `code` `InvalidSwap` when the record no longer has `target.cid`
 * or the repo has moved past `build.swapCommit`, so it was not deleted) or
 * WriteOutcomeUnknownError. Throws TypeError when `target.uri` is not a record URI.
 */
export function submitDelete(
  build: BuildContext,
  target: Pick<DeleteTarget, "uri" | "cid">,
): Promise<void> {
  return build.target.delete({ ...target, ...commitGuardOf(build) });
}
