import { l } from "@atproto/lex";
import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import * as like from "@hypercerts-org/lexicon/app/certified/feed/like";
import * as repost from "@hypercerts-org/lexicon/app/certified/feed/repost";
import * as entityFollow from "@hypercerts-org/lexicon/app/certified/graph/entityFollow";
import * as follow from "@hypercerts-org/lexicon/app/certified/graph/follow";
import type { SDKContext } from "../context.js";
import { RecordResolutionError } from "../errors.js";
import type { WriteOptions } from "../write-options.js";
import { startCall } from "./build-context.js";
import { strictObject } from "./input.js";
import { type RecordTarget, recordTarget } from "./record-target.js";
import { assertExpectedRecordCid, parseOwnTargetUri } from "./record-update.js";
import { type PdsClients, readRecord, type StrongRef } from "./resolve-record-ref.js";
import { submitWrites } from "./submit-writes.js";
import type { PlannedDelete } from "./write-target.js";

const collections = {
  follow: follow.main.$type,
  entityFollow: entityFollow.main.$type,
  like: like.main.$type,
  repost: repost.main.$type,
  badgeAward: award.main.$type,
};
const inputSchema = strictObject({
  targets: l.array(
    strictObject({
      kind: l.enum(["follow", "entityFollow", "like", "repost", "badgeAward"]),
      record: recordTarget,
    }),
    { minLength: 1, maxLength: 200 },
  ),
});

/** The exact social records and badge awards to remove in one commit. */
export interface DeleteRecordsInput {
  /** One to 200 targets. Each URI must belong to the selected repository and match its kind. */
  targets: readonly { kind: keyof typeof collections; record: RecordTarget }[];
}

/** Unique targets, in first occurrence order within each list. */
export interface DeleteRecordsResult {
  /** Versions removed by the commit. */
  deleted: StrongRef[];
  /** URIs already absent when checked. */
  absent: string[];
}

/**
 * Removes selected follows, entity follows, likes, reposts and badge awards in one atomic commit.
 *
 * @remarks
 * Duplicate URIs with identical conditions count once. Conflicting conditions, including mixing
 * pinned and unpinned versions, fail before any request. An already absent record is skipped,
 * even with a CID. The SDK reads the head before checking the records and guards the commit
 * against any intervening write, including another member's write on CGS.
 *
 * @param context - Authenticated SDK context.
 * @param input - Selected records in one repository. The SDK never discovers additional targets.
 * @param options - Use `repo` for CGS or `swapCommit` to supply the expected repository head.
 * @returns Removed versions and already absent URIs. An all-absent batch sends no write.
 * @throws {@link TypeError} For malformed, conflicting, foreign, unsupported or out-of-bounds inputs.
 * @throws {@link RecordResolutionError} If the repository or a target cannot be checked.
 * @throws {@link ServiceAuthError} If the CGS request cannot be authenticated.
 * @throws {@link WriteRejectedError} For a stale version, concurrent edit or denied operation.
 * @throws {@link WriteOutcomeUnknownError} If the reply is lost. Inspect `attempted` before retrying.
 * @throws {@link WriteResultMismatchError} If the server reports inconsistent results.
 * @example Remove duplicate follow records selected by the app
 * ```ts
 * import { deleteRecords } from "@hypercerts-org/sdk/social";
 * await deleteRecords(context, {
 *   targets: follows.map(({uri, cid}) => ({kind: "follow", record: {uri, cid}})),
 * });
 * ```
 */
export async function deleteRecords(
  context: SDKContext,
  input: DeleteRecordsInput,
  options?: WriteOptions,
): Promise<DeleteRecordsResult> {
  const { build, parsed } = startCall(context, "deleteRecords", inputSchema, input, options);
  const seen = new Map<string, string | undefined>();
  const targets = [];
  for (const { kind, record } of parsed.targets) {
    const collection = collections[kind];
    const rkey = parseOwnTargetUri(build, "target", collection, kind, record.uri, {
      verb: "deletes",
    });
    if (seen.has(record.uri)) {
      if (seen.get(record.uri) !== record.cid)
        throw new TypeError(`deleteRecords: conflicting conditions for ${record.uri}.`);
      continue;
    }
    seen.set(record.uri, record.cid);
    targets.push({ record, collection, rkey });
  }
  const swapCommit = build.swapCommit ?? (await build.target.readHead());
  const deletes: PlannedDelete[] = [];
  const absent: string[] = [];
  const clients: PdsClients = new Map();
  for (const { record, collection, rkey } of targets) {
    const stored = await readRecord(context, record.uri, build.operation, clients).catch(
      (error: unknown) => {
        if (error instanceof RecordResolutionError && error.reason === "not_found")
          return undefined;
        throw error;
      },
    );
    if (!stored) {
      absent.push(record.uri);
      continue;
    }
    if (stored.value.$type !== collection)
      throw new RecordResolutionError(`deleteRecords: expected ${collection} at ${record.uri}.`, {
        target: record.uri,
        reason: "invalid",
      });
    assertExpectedRecordCid(build, "record", record.uri, stored, record.cid);
    deletes.push({ collection, rkey, ref: stored.ref });
  }
  if (deletes.length) await submitWrites(build, [], { deletes, swapCommit });
  return { deleted: deletes.map(({ ref }) => ref), absent };
}
