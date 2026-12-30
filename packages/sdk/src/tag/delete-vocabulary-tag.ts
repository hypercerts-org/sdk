import * as vocabularyTag from "@hypercerts-org/lexicon/org/hypercerts/vocab/tag";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteVocabularyTag}: the `org.hypercerts.vocab.tag` record to delete. */
export interface DeleteVocabularyTagInput {
  /**
   * The vocabulary tag to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateVocabularyTagResult} object from {@link createVocabularyTag}, which carries extra
   * fields when the tag had `broader` or `supersededBy`, and is then rejected with
   * `InvalidInputError`).
   */
  tag: RecordTarget;
}

/**
 * Deletes a vocabulary tag (`org.hypercerts.vocab.tag`) from the repository written to.
 *
 * @remarks
 * Deletes only the tag record itself, and nothing is checked about who uses it. Features,
 * attachments, collections, projects and other vocabulary tags (`broader`, `supersededBy`) that
 * point at it are left as they are: their strong references keep the CID of the version they
 * pinned, which no longer resolves to a record after the delete. Update those records first if
 * that matters, or mark the tag `deprecated` with {@link updateVocabularyTag} instead of deleting
 * it.
 *
 * The record key `<category>.<key>` is free again afterwards, so {@link createVocabularyTag} can
 * create a different tag under it.
 *
 * With `tag.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.vocab.tag`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The tag to delete. See {@link DeleteVocabularyTagInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `tag.uri` is not an `org.hypercerts.vocab.tag` URI in the
 * repository written to (a work-scope tag is another collection), `tag.cid` is not a valid CID, or
 * `input` or `input.tag` has unknown fields (such as passing a full {@link
 * CreateVocabularyTagResult}). Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 * `"InvalidSwap"` when `cid` no longer matches or the repository is no longer at the `swapCommit`
 * you passed. Nothing was deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteVocabularyTag } from "@hypercerts-org/sdk/tag";
 *
 * // `context` comes from createSDKContext; `created` came from createVocabularyTag.
 * await deleteVocabularyTag(context, { tag: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result can throw
 * ```ts
 * import { deleteVocabularyTag } from "@hypercerts-org/sdk/tag";
 *
 * // Wrong: throws InvalidInputError when `created` has fields besides `{ uri, cid }` (`broader` or
 * // `supersededBy`, when the input had them).
 * await deleteVocabularyTag(context, { tag: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteVocabularyTag(context, { tag: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteVocabularyTag = deleterOf<DeleteVocabularyTagInput>(
  "deleteVocabularyTag",
  vocabularyTag.main.$type,
  "tag",
);
