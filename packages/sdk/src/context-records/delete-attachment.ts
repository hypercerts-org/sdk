import * as attachment from "@hypercerts-org/lexicon/org/hypercerts/context/attachment";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteAttachment}: the `org.hypercerts.context.attachment` record to delete. */
export interface DeleteAttachmentInput {
  /**
   * The attachment record to delete (for example an update, comment, or report), as `{ uri, cid? }`.
   * Pass only `{ uri, cid }` (not the full {@link CreateAttachmentResult} object from
   * {@link createAttachment}, which can carry extra fields and is rejected with
   * `InvalidInputError`).
   */
  attachment: RecordTarget;
}

/**
 * Deletes an Attachment (`org.hypercerts.context.attachment` — such as an update, comment, or
 * supporting document) from the repository written to.
 *
 * @remarks
 * Deletes only the Attachment record itself. Subjects it pointed at, supporting location and
 * vocabulary tag records, and any replies or reactions pointing at it are left untouched.
 *
 * With `attachment.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.context.attachment`; in an organization (`{ repo }`), deleting a record created
 * by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The attachment record to delete. See {@link DeleteAttachmentInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `attachment.uri` is not an
 * `org.hypercerts.context.attachment` URI in the repository written to, `attachment.cid` is not a
 * valid CID, or `input` or `input.attachment` has unknown fields (such as passing a full {@link
 * CreateAttachmentResult}). Nothing was sent.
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
 * import { deleteAttachment } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createAttachment.
 * await deleteAttachment(context, { attachment: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result can throw
 * ```ts
 * import { deleteAttachment } from "@hypercerts-org/sdk/context";
 *
 * // Wrong: throws InvalidInputError when `created` has fields besides `{ uri, cid }` (`subjects`,
 * // `location`, `description` or `tags`, when the input had them).
 * await deleteAttachment(context, { attachment: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteAttachment(context, { attachment: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteAttachment = deleterOf<DeleteAttachmentInput>(
  "deleteAttachment",
  attachment.main.$type,
  "attachment",
);
