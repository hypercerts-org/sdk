import { prepareChecked, startCall } from "../internal/build-context.js";
import type { StandaloneCreator } from "../internal/create-record.js";
import { compact } from "../internal/input.js";
import { resolveRecordRef } from "../internal/resolve-record-ref.js";
import { submitWrites } from "../internal/submit-writes.js";
import type { ActionOptions, SocialAction } from "./action.js";

/**
 * The function that creates one social record (a follow, an entity follow, a like or a repost) in
 * the client's repo: validates the input, reads the records it must point at, builds the record and
 * writes it.
 *
 * Boundaries:
 * - Writes with a new TID key each call, and looks for nothing that exists already, so calling it
 *   again for the same subject creates another record.
 * - Reads `via` (and, for a like or a repost, the subject) from the PDS that hosts it, and writes
 *   nothing if a read fails.
 * - Does not touch the subject or `via`.
 *
 * The function throws TypeError for invalid input, and what the reads and `submitWrites` throw.
 */
export function createAction<TCreate extends ActionOptions>(
  action: SocialAction<TCreate>,
): StandaloneCreator<TCreate> {
  return async (context, input, options) => {
    const { build, parsed } = startCall(
      context,
      action.names.create,
      action.createInput,
      input,
      options,
    );
    const [subject, via] = await Promise.all([
      action.subject(context, parsed),
      parsed.via === undefined
        ? undefined
        : resolveRecordRef(context, parsed.via.uri, action.names.create),
    ]);
    const record = await prepareChecked(
      build,
      "input",
      action.schema,
      compact({ subject, createdAt: parsed.createdAt ?? build.createdAt, via }) as never,
    );
    // No retry: a second request would create a second record under a new key.
    await submitWrites(build, [record]);
    return record.ref;
  };
}
