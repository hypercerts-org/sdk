import { creatorWithoutCreatedOf, type StandaloneCreator } from "../internal/create-record.js";
import {
  type CreateWorkScopeTagResult,
  type WorkScopeTagInput,
  workScopeTagKind,
} from "./build-tag.js";

/**
 * Creates a work-scope tag (`org.hypercerts.workscope.tag`), a reusable scope atom that CEL work
 * scope expressions are built from, in the authenticated account's repo.
 *
 * @remarks
 * Nothing is deduplicated: without a supplied `rkey`, calling this twice creates two tags, even with
 * the same `key`; with the same `rkey`, a repeat is refused with {@link RecordAlreadyExistsError}.
 * To reuse a tag, pass its URI in `usedTags` of {@link createActivity}.
 *
 * The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the lexicon key
 * rule is `tid`, so a supplied key must be a valid TID; an invalid key throws `InvalidInputError`
 * before any request, and a taken key throws `RecordAlreadyExistsError` without overwriting the
 * existing record). On your own repository, a call with `rkey` that creates only the tag uses
 * `putRecord`, so the OAuth session also needs `update` on `org.hypercerts.workscope.tag`.
 *
 * `parent` and `supersededBy` take a new work-scope tag's fields or `{ uri }` of an existing one,
 * nested to any depth. Everything is created in one write of at most 200 records: all of it exists
 * afterwards, or none does. `createdAt` defaults to the time of the call.
 *
 * A `Blob` in `referenceDocument` is uploaded; a `TypedBlobRef` reuses a blob that must already
 * exist in the target repository, is validated against the field's limits first, and skips the
 * upload (same-repository only; no cross-repository fetch or copy). Blobs are uploaded before the
 * write and are not rolled back if it fails; see {@link uploadBlob}.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The tag's data. See {@link WorkScopeTagInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new tag's URI and CID, and the results for the tags it points
 * at. See {@link CreateWorkScopeTagResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an invalid `rkey`, a `parent`
 * or `supersededBy` that is not a tag's data or `{ uri }` (or combines `uri` with other fields, or
 * points at another type of record), more new records than one write holds, or a value the lexicon
 * does not allow. Nothing was written. Blobs may already have been uploaded when a lexicon rule
 * rejects a record.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link RecordResolutionError} If an existing record the input points at cannot be read,
 * or the SDK cannot check whether a supplied `rkey` is free ("cannot check whether … already
 * exists"): when the call also creates nested tags, the supplied `rkey` is read first; a single
 * tag's key is read only for organization writes through CGS (`{ repo }`), and only after the
 * tag's `referenceDocument` is uploaded, so that blob stays uploaded. Nested new tags get generated
 * TIDs, so no key is checked for them. `reason` says whether retrying can help (`"unavailable"`) or
 * not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or an upload fails.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates everything or fails with
 * {@link RecordAlreadyExistsError}; if that record was deleted in between, a retry writes new
 * supporting records too. Check that URI and compare its CID with `attempted` before relying on the
 * records.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { createWorkScopeTag } from "@hypercerts-org/sdk/tag";
 *
 * // `context` comes from createSDKContext.
 * const tag = await createWorkScopeTag(context, {
 *   key: "mangrove_restoration",
 *   name: "Mangrove restoration",
 *   category: "topic",
 *   parent: { key: "ecosystem_restoration", name: "Ecosystem restoration" }, // created too
 * });
 * console.log(tag.uri, tag.parent?.uri);
 * ```
 *
 * @example A vocabulary tag is not a work-scope tag
 * ```ts
 * import { createWorkScopeTag } from "@hypercerts-org/sdk/tag";
 *
 * await createWorkScopeTag(context, {
 *   key: "site",
 *   name: "Site",
 *   // InvalidInputError: this field holds org.hypercerts.workscope.tag
 *   parent: { uri: "at://did:plc:abc123/org.hypercerts.vocab.tag/zone-role.site" },
 * });
 * ```
 */
export const createWorkScopeTag: StandaloneCreator<WorkScopeTagInput, CreateWorkScopeTagResult> =
  creatorWithoutCreatedOf("createWorkScopeTag", workScopeTagKind);
