import type { SDKContext } from "../context.js";
import type { CreateOptions } from "../write-options.js";
import { createBuildContext } from "./build-context.js";
import type { RecordKind } from "./record-kind.js";
import type { StrongRef } from "./resolve-record-ref.js";
import { planNew, prepareSlots, resultOf } from "./slots.js";
import { submitCreateOnly, submitWrites } from "./submit-writes.js";

/**
 * The public creator of a record kind, named `operation` in error messages: creates one record and
 * every new record it points at. Validates `input`, reads what the call depends on, builds the
 * records and writes them. Nothing is written unless the whole input is valid, and nothing is
 * uploaded when an existing record cannot be read or the chosen key of one of several new records
 * is taken. The key of a single create-only record (below) is checked when it is written, after
 * its blobs are uploaded.
 *
 * Backs the standalone creators, which therefore share their builders with
 * `createActivity`. Returns the new record's reference with `created: true`, and the result of
 * every record its reference fields point at under the same field names (see `referencedResults`).
 * `TResult` is the public result type of the caller, which declares the same shape.
 *
 * A record that is the only one the call creates and has a key the input or the caller decided (a
 * profile's `self`, a vocabulary tag's `<category>.<key>`, or a supplied `rkey`) is written with
 * `submitCreateOnly`, so an existing record is reported instead of overwritten, even when two calls
 * race. Through CGS that write first reads the key, which can throw RecordResolutionError after the
 * uploads. Everything else is written with `submitWrites` in one request, after checking that no
 * new record's chosen key is taken.
 *
 * The creator throws InvalidInputError for invalid input or more records than one write holds, and
 * what the reads and the writes throw.
 */
export function creatorOf<T extends { createdAt?: string | undefined }, TResult>(
  operation: string,
  kind: RecordKind<T>,
): StandaloneCreator<T, TResult> {
  return async (context, input, options) => {
    const build = createBuildContext(context, operation, options);
    const root = planNew(build, "input", kind, input, options?.rkey);
    const { created, refOf, fresh, createOnly } = await prepareSlots(build, [root], {
      createOnly: true,
    });
    const records = [...created.values()];
    const [only] = records;
    const topLevel = created.get(root);
    if (createOnly && only !== undefined) {
      await submitCreateOnly(
        build,
        only,
        options?.rkey === undefined
          ? undefined
          : { retrySafe: true, retrySafeReason: RKEY_RETRY_SAFE_REASON },
      );
    } else {
      const allKeysChosen = fresh.every((slot) => slot.choice.key !== undefined);
      // A caller-supplied key makes an atomic create safe to repeat: if the first attempt landed,
      // the key is taken, so a retry stops before writing anything.
      const retrySafe = allKeysChosen || options?.rkey !== undefined;
      const retrySafeReason = options?.rkey === undefined ? undefined : RKEY_RETRY_SAFE_REASON;
      await submitWrites(build, records, {
        retrySafe,
        ...(retrySafeReason === undefined ? {} : { retrySafeReason }),
        ...(options?.rkey === undefined || topLevel === undefined ? {} : { suppliedKey: topLevel }),
      });
    }

    return resultOf(root, created, refOf);
  };
}

/**
 * Why a call with a supplied `rkey` is safe to repeat after an unknown outcome: the top-level key
 * is chosen, so the call either creates everything or fails because that key is taken.
 */
export const RKEY_RETRY_SAFE_REASON =
  "the record at the supplied `rkey` is only created if absent, so the call either creates everything or fails because a record already exists at that key";

/**
 * Like `creatorOf`, but the top-level result is the new record's `StrongRef` with no `created`
 * flag: the call always creates that record, so the flag would carry no information. Nested
 * results keep theirs. `TResult` declares `uri` and `cid` and the nested results.
 */
export function creatorWithoutCreatedOf<
  T extends { createdAt?: string | undefined },
  TResult extends StrongRef,
>(operation: string, kind: RecordKind<T>): StandaloneCreator<T, TResult> {
  const create = creatorOf<T, TResult & { created: true }>(operation, kind);
  return async (context, input, options) => {
    const { created: _created, ...result } = await create(context, input, options);
    return result as unknown as TResult;
  };
}

/**
 * Like `creatorOf` for a record that points at no other record: returns only its URI and CID.
 *
 * Used by the standalone creators.
 */
export function standaloneCreatorOf<T extends { createdAt?: string | undefined }>(
  operation: string,
  kind: RecordKind<T>,
): StandaloneCreator<T> {
  const create = creatorOf<T, StrongRef>(operation, kind);
  return async (context, input, options) => {
    const { uri, cid } = await create(context, input, options);
    return { uri, cid };
  };
}

/**
 * A function that creates one record on its own, as the standalone creators are. It returns the
 * new record's URI and CID, or `TResult` for a record that points at other records, which also
 * reports those.
 */
export type StandaloneCreator<T, TResult = StrongRef> = (
  context: SDKContext,
  input: T,
  options?: CreateOptions,
) => Promise<TResult>;
