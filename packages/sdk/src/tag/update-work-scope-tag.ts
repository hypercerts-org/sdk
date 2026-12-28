import * as workScopeTag from "@hypercerts-org/lexicon/org/hypercerts/workscope/tag";
import type { SDKContext } from "../context.js";
import { refuseFields } from "../internal/build-context.js";
import { compact, nullableText, nullableUnknown } from "../internal/input.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { type ExistingRecord, resultOf } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import {
  assertNoSelfReference,
  patchTagFields,
  type TagPatchFields,
  tagPatchFields,
  type WorkScopeTagEntryResult,
  type WorkScopeTagInput,
  workScopeTagKind,
} from "./build-tag.js";

/**
 * The fields to change on an existing `org.hypercerts.workscope.tag` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values, `createdAt` and any extra fields on the
 * stored record included; `null` removes an optional field.
 *
 * `key` cannot be changed, and passing it throws `InvalidInputError`: CEL expressions name the tag
 * by it, so a record with another key would no longer match the expressions written for it. To
 * rename a scope, create the tag under its new key with {@link createWorkScopeTag} and set
 * `supersededBy` on this one.
 */
export interface UpdateWorkScopeTagInput extends TagPatchFields {
  /**
   * The work-scope tag to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createWorkScopeTag}.
   */
  tag: RecordTarget;
  /**
   * The new kind of scope: `topic`, `language`, `domain` or `method`. Other values are accepted. At
   * most 50 characters. `null` clears it.
   */
  category?: string | null | undefined;
  /**
   * The new lifecycle status: `proposed`, `accepted` or `deprecated`. Other values are accepted. At
   * most 20 characters. `null` clears it.
   */
  status?: string | null | undefined;
  /**
   * The new parent in a hierarchy: the data of a new work-scope tag, `{ uri }` of an existing one,
   * or `null` to clear it.
   */
  parent?: WorkScopeTagInput | ExistingRecord | null | undefined;
  /**
   * The replacement of a deprecated tag: the data of a new work-scope tag, `{ uri }` of an
   * existing one, or `null` to clear it.
   */
  supersededBy?: WorkScopeTagInput | ExistingRecord | null | undefined;
}

/**
 * The result of {@link updateWorkScopeTag}: the tag's URI and new CID, plus the results for
 * `parent` and `supersededBy` when the call set them.
 */
export interface UpdateWorkScopeTagResult extends StrongRef {
  /** Present when the call set `parent` to a new or existing tag. */
  parent?: WorkScopeTagEntryResult;
  /** Present when the call set `supersededBy` to a new or existing tag. */
  supersededBy?: WorkScopeTagEntryResult;
}

const REFUSED_FIELDS = {
  key: "CEL expressions name the tag by its key, so a record with another key would no longer match the expressions written for it. Create the tag under its new key with createWorkScopeTag, and set supersededBy on this one",
} as const;

const WORK_SCOPE_TAG_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateWorkScopeTag",
  schema: workScopeTag.main,
  noun: "work-scope tag",
  targetField: "tag",
  required: ["name"],
  fields: {
    ...tagPatchFields,
    category: nullableText,
    status: nullableText,
    parent: nullableUnknown,
    supersededBy: nullableUnknown,
  },
  beforeParse: (build, input) => refuseFields(build, input, REFUSED_FIELDS),
});

const SCALAR_FIELDS = ["category", "status"] as const;

/**
 * Updates an existing work-scope tag (`org.hypercerts.workscope.tag`) in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), keeping its record key, `key`,
 * `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The tag target `{ uri, cid? }` and at least one field to update or clear (`null`
 *   clears an optional field; omitted fields stay as they are). Fails if the record changed since
 *   it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a tag in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The tag's URI and new CID, plus `parent` and `supersededBy` when set by the call.
 *
 * @throws {@link InvalidInputError} Invalid input, `key` passed, no fields to update, a `Blob` or
 *   `TypedBlobRef` in `referenceDocument` with a missing/invalid MIME type or over 10 MB, a
 *   `parent` or `supersededBy` that is not a tag's data or `{ uri }` (or combines `uri` with other
 *   fields, or points at another type of record), a reference to the tag itself, more than 200
 *   records in one write, a URI that is not an `org.hypercerts.workscope.tag` record or belongs to
 *   another repository, or a resulting record that fails lexicon validation. Input and blob-limit
 *   checks run before the blob is uploaded; nothing is written.
 * @throws {@link RecordResolutionError} The tag, a referenced `{ uri }` record or a repository
 *   cannot be read, or the SDK cannot read the repository's latest commit (`reason: "not_found"`,
 *   `"invalid"`, or `"unavailable"`); or the stored tag is not a valid
 *   `org.hypercerts.workscope.tag` record (`reason: "invalid"`). Nothing was written. If the read
 *   that failed is the one after an upload, the uploaded blob is not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `tag.cid` does not match or the tag (or repo, when also creating new
 *   tags) changed concurrently. Nothing was written. Without a pinned `tag.cid`, call again to
 *   read afresh; a stale `tag.cid` fails again, so call again without it, or with the tag's current
 *   CID. With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at
 *   it: calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; a blob uploaded
 *   earlier in the call stays uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `parent` and `supersededBy` are strong references: each record is read to pin
 * its current CID, and a new tag in either field is created with a generated key, as in
 * {@link createWorkScopeTag}. A tag cannot point at itself. The URIs in `sameAs` and a
 * `referenceDocument` URL are plain strings: they are stored as given and never fetched or looked
 * up.
 *
 * Records that point at this tag (Activities that list it in the `usedTags` of their work scope,
 * other tags) are not changed and are not checked: their strong references keep the CID of the
 * version they pinned, the one before this update. They are not re-pinned, so a reader that follows
 * one by its CID sees the old tag, and one that follows the URI sees the new one. The SDK does not
 * check that a `deprecated` tag has a `supersededBy`.
 *
 * Sends a single `putRecord` + `swapRecord` when no new tag is created, or one atomic
 * `applyWrites` + `swapCommit` when creating them. Through CGS, a call that creates new tags is one
 * `applyWrites` with no per-record check and no default `swapCommit`: pass `swapCommit`
 * ({@link WriteOptions}) to guard it. A `Blob` in `referenceDocument` is uploaded before the write
 * and is not rolled back if it fails; see {@link uploadBlob}. A `TypedBlobRef` reuses a blob that
 * must already exist in the target repository, validates it against the field's limits before the
 * write, and skips the upload; reuse is same-repository only, and a missing blob surfaces the
 * underlying PDS/CGS write error. The tag is read first, and read again
 * when the call uploads a blob or has other records to read or create (a `{ uri }` reference, a new
 * tag); `tag.cid` is checked on every read, so a change that lands during the upload fails after
 * the blob is uploaded.
 *
 * With OAuth, the session needs `update` permission on `org.hypercerts.workscope.tag`, and `create`
 * too when the call writes new tags.
 *
 * @example
 * ```ts
 * import { updateWorkScopeTag } from "@hypercerts-org/sdk/tag";
 *
 * // `context` comes from createSDKContext; `created` came from createWorkScopeTag.
 * const updated = await updateWorkScopeTag(context, {
 *   tag: { uri: created.uri, cid: created.cid },
 *   name: "Mangrove restoration and care",
 *   status: "accepted",
 *   category: null, // clears the category
 * });
 * ```
 *
 * @example A vocabulary tag is not a work-scope tag
 * ```ts
 * import { updateWorkScopeTag } from "@hypercerts-org/sdk/tag";
 *
 * await updateWorkScopeTag(context, {
 *   tag: { uri: created.uri },
 *   // InvalidInputError: this field holds org.hypercerts.workscope.tag
 *   parent: { uri: "at://did:plc:abc123/org.hypercerts.vocab.tag/zone-role.site" },
 * });
 * ```
 */
export async function updateWorkScopeTag(
  context: SDKContext,
  input: UpdateWorkScopeTagInput,
  options?: WriteOptions,
): Promise<UpdateWorkScopeTagResult> {
  return runRecordPatch(context, WORK_SCOPE_TAG_PATCH_SPEC, input, options, (build, parsed) => {
    const parentSlot = patch.planPatchedSlot(
      build,
      "input.parent",
      parsed.parent,
      workScopeTagKind,
    );
    const supersededSlot = patch.planPatchedSlot(
      build,
      "input.supersededBy",
      parsed.supersededBy,
      workScopeTagKind,
    );
    assertNoSelfReference(build, "work-scope tag", parsed.tag.uri, parentSlot, supersededSlot);

    return {
      slots: patch.collectSlots(parentSlot, supersededSlot),
      media: { referenceDocument: [parsed.referenceDocument, "blob"] as const },
      buildRecord: (current, media, _extra, refOf, skipSlots) =>
        compact({
          ...patch.applyNullableFields(
            patchTagFields(current, parsed, media, skipSlots),
            parsed,
            SCALAR_FIELDS,
          ),
          parent: patch.resolvePatchedSlot(
            parsed.parent,
            current.parent,
            parentSlot,
            refOf,
            skipSlots,
          ),
          supersededBy: patch.resolvePatchedSlot(
            parsed.supersededBy,
            current.supersededBy,
            supersededSlot,
            refOf,
            skipSlots,
          ),
        }) as Omit<workScopeTag.Main, "$type">,
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          parent: parentSlot && resultOf<WorkScopeTagEntryResult>(parentSlot, created, refOf),
          supersededBy:
            supersededSlot && resultOf<WorkScopeTagEntryResult>(supersededSlot, created, refOf),
        }),
      }),
    };
  });
}
