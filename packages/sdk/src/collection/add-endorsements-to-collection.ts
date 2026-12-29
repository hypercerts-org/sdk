import { l } from "@atproto/lex";
import type { AwardSubject } from "../badge/award-badge.js";
import { parseSubjects, prepareAwards } from "../badge/build-award.js";
import { endorsementDefinition } from "../badge/endorsement-definition.js";
import type { SDKContext } from "../context.js";
import { strictObject, WEIGHT_MAX_LENGTH, weightString } from "../internal/input.js";
import { type RecordTarget, recordTarget, recordUri } from "../internal/record-target.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { SupportingRecordRef } from "../internal/slots.js";
import { assertWithinWriteLimit } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import {
  assertCollectionCapacity,
  collectionItem,
  MAX_COLLECTION_ITEMS,
  startCollection,
  submitCollectionUpdate,
} from "./collection-record.js";
import { endorsementReader, pinned, readEndorsementList } from "./endorsement-list.js";

const weight = l.optional(weightString(WEIGHT_MAX_LENGTH));
const spec = {
  operation: "addEndorsementsToCollection",
  schema: strictObject({
    collection: pinned,
    definitionUri: l.optional(recordUri),
    items: l.array(
      l.union([
        strictObject({ award: recordTarget, weight }),
        strictObject({ subject: l.unknown(), weight }),
      ]),
      { minLength: 1, maxLength: MAX_COLLECTION_ITEMS },
    ),
  }),
};

/** New and existing awards to append to one endorsement list. */
export interface AddEndorsementsToCollectionInput {
  /** The exact list version the user edited. */
  collection: { uri: string; cid: string };
  /** A previously verified definition URI to recheck for new awards instead of discovering one. */
  definitionUri?: string | undefined;
  /** Supply a subject to endorse or an existing award to reuse, with an optional positive weight. */
  items: readonly (({ subject: AwardSubject } | { award: RecordTarget }) & {
    weight?: string | undefined;
  })[];
}

/** The updated list reference and the awards appended in input order. */
export interface AddEndorsementsToCollectionResult extends StrongRef {
  /** Number of items appended. */
  added: number;
  /** Award references, each marked as new or reused. */
  awards: SupportingRecordRef[];
  /** Definition for newly issued awards. Absent when all awards were reused. */
  definition?: SupportingRecordRef;
}

/**
 * Appends endorsements to a `list:endorsements` collection and creates any new awards in one commit.
 *
 * @remarks
 * The list, new awards and any new definition share a 200-write budget. The list holds at
 * most 1,000 items. Supply each subject once per call. Reusing an already listed URI fails.
 * The SDK checks existing awards against their issuer's own pinned Endorsement definition.
 * It does not search for prior awards for new subjects. Use {@link addCollectionItems} for
 * arbitrary record references. Account DIDs are stored as given. Record subjects and
 * existing awards are read and pinned to their current CIDs. An optional award CID
 * must match. Only writes to the target repository share the commit guard.
 *
 * @param context - Authenticated SDK context.
 * @param input - A pinned collection and an ordered mix of new subjects and existing awards.
 * @param options - Use `repo` to write as a group and `swapCommit` to supply a commit guard.
 * @returns The updated list, award references, count and any definition used to issue awards.
 * @throws {@link TypeError} For invalid items, duplicates, the wrong list type or too many writes.
 * @throws {@link Error} If the list is full or the client is unauthenticated.
 * @throws {@link RecordResolutionError} If the list, head, badge, subject or award cannot be read.
 * @throws {@link PermissionError} If the definition or issuer is ineligible.
 * @throws {@link ServiceAuthError} If CGS authentication fails.
 * @throws {@link SignatureError} If signing fails.
 * @throws {@link WriteRejectedError} For a stale version, concurrent edit or refusal.
 * @throws {@link WriteOutcomeUnknownError} If the commit cannot be confirmed. Inspect `attempted`.
 * @throws {@link WriteResultMismatchError} If the server reports different references.
 * @example
 * ```ts
 * import { addEndorsementsToCollection } from "@hypercerts-org/sdk/collection";
 * const updated = await addEndorsementsToCollection(context, {
 *   collection: { uri: list.uri, cid: list.cid },
 *   items: [{ award: { uri: award.uri } }, { subject: { did }, weight: "2" }],
 * });
 * ```
 */
export async function addEndorsementsToCollection(
  context: SDKContext,
  input: AddEndorsementsToCollectionInput,
  options?: WriteOptions,
): Promise<AddEndorsementsToCollectionResult> {
  const { build, parsed, rkey } = startCollection(context, spec, input, options);
  const subjects = parseSubjects(
    build,
    parsed.items.flatMap((item) => ("subject" in item ? [item.subject] : [])),
  );
  assertWithinWriteLimit(build.operation, 1 + subjects.length);
  const list = await readEndorsementList(build, parsed.collection);
  assertCollectionCapacity(
    build,
    "Collection",
    parsed.collection.uri,
    list.items.length,
    parsed.items.length,
  );
  const seen = new Set<string>(list.items.map((item) => item.itemIdentifier.uri));
  const keys = new Set<string>(subjects.map((s) => ("did" in s ? s.did : s.uri)));
  const existing = new Map<string, StrongRef>();
  const readAward = endorsementReader(build);
  for (const item of parsed.items) {
    if (!("award" in item)) continue;
    const { uri } = item.award;
    if (seen.has(uri)) throw new TypeError(`${build.operation}: duplicate award ${uri}.`);
    seen.add(uri);
    const { key, ref } = await readAward(item.award);
    if (keys.has(key)) throw new TypeError(`${build.operation}: duplicate subject ${key}.`);
    keys.add(key);
    existing.set(uri, ref);
  }
  const prepare = async () => {
    const plan = await endorsementDefinition(build, parsed.definitionUri);
    assertWithinWriteLimit(build.operation, 1 + subjects.length + (plan.kind === "new" ? 1 : 0));
    return prepareAwards(build, {}, subjects, plan);
  };
  const batch = subjects.length ? await prepare() : undefined;
  let index = 0;
  const awards: SupportingRecordRef[] = [];
  const appended = parsed.items.map((item) => {
    const ref = "award" in item ? existing.get(item.award.uri) : batch?.result.awards[index++];
    if (!ref) throw new Error("Missing prepared endorsement");
    const { uri, cid } = ref;
    awards.push({ uri, cid, created: "subject" in item });
    return collectionItem({ uri, cid }, item.weight);
  });
  const updated = await submitCollectionUpdate(
    build,
    { ...list.current, items: [...list.items, ...appended] },
    rkey,
    list.cid,
    { creates: batch?.writes ?? [], swapCommit: list.swapCommit },
  );
  return {
    ...updated.ref,
    added: awards.length,
    awards,
    ...(batch ? { definition: batch.result.definition } : {}),
  };
}
