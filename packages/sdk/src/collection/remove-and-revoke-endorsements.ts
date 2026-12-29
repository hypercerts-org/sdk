import { l } from "@atproto/lex";
import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import { parseOwnTargetUri } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { assertWithinWriteLimit } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import { startCollection, submitCollectionUpdate } from "./collection-record.js";
import { endorsementReader, pinned, readEndorsementList } from "./endorsement-list.js";

const spec = {
  operation: "removeAndRevokeEndorsements",
  schema: strictObject({
    collection: pinned,
    awards: l.array(pinned, { minLength: 1, maxLength: 199 }),
  }),
};

/** The exact list and award versions selected for removal and revocation. */
export interface RemoveAndRevokeEndorsementsInput {
  /** The saved endorsement list. */
  collection: { uri: string; cid: string };
  /** One to 199 distinct listed awards belonging to the writing repository. */
  awards: readonly { uri: string; cid: string }[];
}

/** Updated list reference, number of entries removed and deleted award versions. */
export interface RemoveAndRevokeEndorsementsResult extends StrongRef {
  /** Number of list entries removed, including repeated occurrences. */
  removed: number;
  /** One deleted version per selected award. */
  revoked: StrongRef[];
}

/**
 * Removes selected entries from a `list:endorsements` collection and permanently deletes their
 * awards in the same commit. For ordinary removal use {@link removeCollectionItems} instead.
 *
 * @remarks
 * Each award must still have its listed CID and an eligible pinned definition. The operation
 * removes every matching occurrence while preserving unrelated entries and their weights.
 * Other lists referencing a revoked award are untouched.
 *
 * @param context - Authenticated SDK context.
 * @param input - The list and the exact awards to revoke.
 * @param options - Use `repo` for CGS or `swapCommit` to supply the commit guard.
 * @returns Updated list reference, removed count and revoked references.
 * @throws {@link TypeError} For invalid, foreign, repeated, unlisted or mismatched selections.
 * @throws {@link RecordResolutionError} If a required record or commit cannot be read.
 * @throws {@link PermissionError} For ineligible endorsements.
 * @throws {@link ServiceAuthError} If CGS authentication fails.
 * @throws {@link SignatureError} If the list cannot be signed.
 * @throws {@link WriteRejectedError} For stale versions, intervening edits or refusal.
 * @throws {@link WriteOutcomeUnknownError} If the reply is lost. Inspect every attempted URI.
 * @throws {@link WriteResultMismatchError} If the server reports inconsistent results.
 * @example
 * ```ts
 * import { removeAndRevokeEndorsements } from "@hypercerts-org/sdk/collection";
 * await removeAndRevokeEndorsements(context, {
 *   collection: { uri: list.uri, cid: list.cid },
 *   awards: [{ uri: award.uri, cid: award.cid }],
 * });
 * ```
 */
export async function removeAndRevokeEndorsements(
  context: SDKContext,
  input: RemoveAndRevokeEndorsementsInput,
  options?: WriteOptions,
): Promise<RemoveAndRevokeEndorsementsResult> {
  const { build, parsed, rkey } = startCollection(context, spec, input, options);
  assertWithinWriteLimit(build.operation, 1 + parsed.awards.length);
  const selected = new Map<string, string>();
  const targets = parsed.awards.map((record) => {
    const key = parseOwnTargetUri(build, "award", award.main.$type, "award", record.uri, {
      verb: "deletes",
    });
    if (selected.has(record.uri))
      throw new TypeError(`${build.operation}: duplicate award ${record.uri}.`);
    selected.set(record.uri, record.cid);
    return { record, key };
  });
  const list = await readEndorsementList(build, parsed.collection);
  const found = new Set<string>();
  const items = list.items.filter(({ itemIdentifier: { uri, cid } }) => {
    const expected = selected.get(uri);
    if (expected === undefined) return true;
    if (expected !== cid)
      throw new TypeError(`${build.operation}: selected version of ${uri} differs from the list.`);
    found.add(uri);
    return false;
  });
  if (found.size !== selected.size)
    throw new TypeError(`${build.operation}: every selected award must be listed.`);
  const readAward = endorsementReader(build);
  const deletes = [];
  for (const { record, key } of targets) {
    const { ref } = await readAward(record);
    deletes.push({ collection: award.main.$type, rkey: key, ref });
  }
  const updated = await submitCollectionUpdate(build, { ...list.current, items }, rkey, list.cid, {
    deletes,
    swapCommit: list.swapCommit,
  });
  return {
    ...updated.ref,
    removed: list.items.length - items.length,
    revoked: deletes.map((d) => d.ref),
  };
}
