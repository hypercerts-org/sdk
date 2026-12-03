import { prepareChecked, startCall } from "../internal/build-context.js";
import type { StandaloneCreator } from "../internal/create-record.js";
import { deleterOf } from "../internal/delete-record.js";
import { compact } from "../internal/input.js";
import { resolveRecordRef } from "../internal/resolve-record-ref.js";
import { submitWrites } from "../internal/submit-writes.js";
import type { ActionOptions, SocialAction, UndoField, UndoFunction, UndoInput } from "./action.js";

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
export function createAction<TCreate extends ActionOptions, TField extends UndoField>(
  action: SocialAction<TCreate, TField>,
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

/**
 * The function that deletes the one social record whose URI the input gives, from the client's repo.
 *
 * Boundaries:
 * - Deletes exactly that record, with one `submitDelete` request, and looks at nothing else: no scan
 *   of the collection, no read of the record or of what it points at, no indexer. Another record
 *   for the same subject, for example a duplicate like, is not touched.
 * - Refuses, before anything is sent, a URI that is not in the action's collection or not in the
 *   signed-in account's repository, so a wrong URI (the subject's, for example) cannot delete
 *   anything. The PDS would refuse another account's record anyway; this says why.
 * - With `cid` the delete is guarded by it (see `submitDelete`); without it, it is not.
 *
 * The function throws TypeError for invalid input, Error when the client is not authenticated, and
 * what `submitDelete` throws.
 */
export function undoAction<TCreate extends ActionOptions, TField extends UndoField>(
  action: SocialAction<TCreate, TField>,
): UndoFunction<UndoInput<TField>> {
  return deleterOf(action.names.undo, action.schema.$type, action.undoField, {
    collectionHint: `Pass the URI of the ${action.schema.$type} record the account created (for example the \`uri\` its create function returned), not the URI of its subject.`,
  });
}
