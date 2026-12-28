import * as workScopeTag from "@hypercerts-org/lexicon/org/hypercerts/workscope/tag";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteWorkScopeTag}: the `org.hypercerts.workscope.tag` record to delete. */
export interface DeleteWorkScopeTagInput {
  /**
   * The work-scope tag to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateWorkScopeTagResult} object from {@link createWorkScopeTag}, which carries extra
   * fields when the tag had `parent` or `supersededBy`, and is then rejected with
   * `InvalidInputError`).
   */
  tag: RecordTarget;
}

/**
 * Deletes a work-scope tag (`org.hypercerts.workscope.tag`) from the repository written to.
 *
 * @remarks
 * Deletes only the tag record itself, and nothing is checked about who uses it. Activities that
 * list it in the `usedTags` of their work scope and other work-scope tags (`parent`,
 * `supersededBy`) that point at it are left as they are: their strong references keep the CID of
 * the version they pinned, which no longer resolves to a record after the delete, and a CEL
 * expression that names the tag's `key` is not changed. Update those records first if that matters,
 * or mark the tag `deprecated` with {@link updateWorkScopeTag} instead of deleting it.
 *
 * With `tag.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.workscope.tag`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The tag to delete. See {@link DeleteWorkScopeTagInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `tag.uri` is not an `org.hypercerts.workscope.tag` URI in
 * the repository written to (a vocabulary tag is another collection), `tag.cid` is not a valid CID,
 * or `input` or `input.tag` has unknown fields (such as passing a full {@link
 * CreateWorkScopeTagResult}). Nothing was sent.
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
 * import { deleteWorkScopeTag } from "@hypercerts-org/sdk/tag";
 *
 * // `context` comes from createSDKContext; `created` came from createWorkScopeTag.
 * await deleteWorkScopeTag(context, { tag: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example A vocabulary tag is not a work-scope tag
 * ```ts
 * import { deleteWorkScopeTag } from "@hypercerts-org/sdk/tag";
 *
 * // Wrong: this is a vocabulary tag, so this throws InvalidInputError and nothing is sent. Use
 * // deleteVocabularyTag for it.
 * await deleteWorkScopeTag(context, {
 *   tag: { uri: "at://did:plc:abc123/org.hypercerts.vocab.tag/zone-role.site" },
 * });
 * ```
 */
export const deleteWorkScopeTag = deleterOf<DeleteWorkScopeTagInput>(
  "deleteWorkScopeTag",
  workScopeTag.main.$type,
  "tag",
);
