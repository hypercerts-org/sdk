import { type DidString, l, type TypedBlobRef } from "@atproto/lex";
import * as definition from "@hypercerts-org/lexicon/app/certified/badge/definition";
import type { SDKContext } from "../context.js";
import { blobOrRef, compact, isBlob, nullableText, optionalText } from "../internal/input.js";
import { type BlobInput, isBlobRef, resolvePatchedMedia, uploadField } from "../internal/media.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { WriteOptions } from "../write-options.js";
import { assertBadgeIconAllowed, issuerEntries } from "./create-badge-definition.js";

/**
 * The fields to change on an existing `app.certified.badge.definition` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `createdAt` and any extra fields on the stored record are always preserved untouched.
 */
export interface UpdateBadgeDefinitionInput {
  /**
   * The badge definition to update: `{ uri, cid? }`. Pass `{ uri, cid }`, not the `definition`
   * entry of an {@link awardBadge} result, which also has `created` and is rejected with
   * `InvalidInputError`.
   */
  definition: RecordTarget;
  /** The new display title (at most 256 characters). Required on the record, so cannot be `null`. */
  title?: string | undefined;
  /**
   * The new category, for example `endorsement`, `verification`, `participation`, `certification`,
   * `affiliation` or `recognition`. Any other value is accepted. At most 100 characters. Required on
   * the record, so cannot be `null`.
   */
  badgeType?: string | undefined;
  /** A new short statement of what the badge represents (at most 500 graphemes), or `null` to clear it. */
  description?: string | null | undefined;
  /**
   * A new icon: a PNG, JPEG, WebP or SVG `Blob` or `File` of at most 1 MiB that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), or `null` to remove the icon. A URL is not accepted.
   */
  icon?: BlobInput | null | undefined;
  /**
   * The accounts allowed to award the badge, as DIDs (at most 100), replacing the stored list.
   * `[]`: no one may award the badge. `null`: removes the list, so **anyone** may award it.
   */
  allowedIssuers?: readonly string[] | null | undefined;
}

const DEFINITION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateBadgeDefinition",
  schema: definition.main,
  noun: "badge definition",
  targetField: "definition",
  required: ["title", "badgeType"],
  fields: {
    title: optionalText,
    badgeType: optionalText,
    description: nullableText,
    icon: l.optional(l.nullable(blobOrRef)),
    allowedIssuers: l.optional(l.nullable(l.array(l.string({ format: "did" })))),
  },
});

/**
 * Updates an existing `app.certified.badge.definition` record in the signed-in account's repository
 * (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and any untouched fields.
 *
 * @remarks
 * **Existing awards are not changed.** An award pins the definition by its URI and the CID of the
 * version it was made with. Updating writes a new version of the definition with a new CID, so
 * existing awards keep pointing at the old version, which is no longer the stored one, and the SDK
 * does not look for them or re-pin them. A reader that compares an award's pinned CID with the
 * definition's current CID sees them differ. The same holds for `allowedIssuers`: {@link awardBadge}
 * checks it when it makes an award, so a new list applies only to awards made afterwards.
 *
 * `allowedIssuers` replaces the stored list as a whole. `[]` means no one may award the badge,
 * which is how to stop new awards without deleting the definition. `null` removes the list, which
 * means **anyone** may award it: it does not lock the badge. Its entries are plain DIDs, stored as
 * given and never looked up.
 *
 * `icon` is uploaded before the record is written when it is a `Blob`/`File`. The SDK checks its
 * type and size against the lexicon (PNG, JPEG, WebP or SVG, at most 1 MiB) first, so a value the
 * record would reject is not uploaded. Blobs are uploaded before the write and are not rolled back
 * if it fails; see {@link uploadBlob}. A `TypedBlobRef` icon reuses a blob that must already exist
 * in the target repository, validates it against the icon limits first, and skips the upload;
 * same-repository reuse only, and a missing blob surfaces the underlying PDS/CGS write error. The
 * definition is read first, and read again when the call uploads an icon,
 * so a call without one reads once. A pinned `definition.cid` is checked on every read, so a change
 * that lands during the upload fails after the icon is uploaded, with `InvalidSwap`.
 *
 * Sends one `putRecord` guarded by `swapRecord`, so only a change to this definition conflicts. The
 * record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The definition target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). With `cid`, fails if the
 *   record changed since that version.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a definition in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The definition's URI and new CID.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, `title` or `badgeType` as
 * `null`, an
 *   `allowedIssuers` entry that is not a DID, an `icon` that is not a PNG, JPEG, WebP or SVG of at
 *   most 1 MiB (or a `TypedBlobRef` the icon field does not accept), a URI that is not an `app.certified.badge.definition` record or belongs to another
 *   repository, or a resulting record that fails lexicon validation. Nothing is uploaded or written
 *   for input or icon errors.
 * @throws {@link RecordResolutionError} The definition or the repository cannot be read
 *   (`reason: "not_found"`, `"invalid"`, or `"unavailable"`), or the stored record is not a valid
 *   `app.certified.badge.definition` (`reason: "invalid"`). Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write, including
 *   `code: "InvalidSwap"` when `definition.cid` does not match or the definition changed
 *   concurrently. Nothing was written. A stale `definition.cid` fails again, so call again without
 *   it, or with the definition's current CID. With a `swapCommit` you passed, `InvalidSwap` also
 *   means the repository is no longer at it: pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; an icon uploaded
 *   earlier in the call stays uploaded.
 * @throws {@link Error} The client is not authenticated, or the icon upload failed.
 *
 * @example
 * ```ts
 * import { updateBadgeDefinition } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `created` came from createBadgeDefinition.
 * const updated = await updateBadgeDefinition(context, {
 *   definition: { uri: created.uri, cid: created.cid },
 *   title: "Verified land steward",
 *   description: null, // removes the description
 *   allowedIssuers: ["did:plc:abc123"], // replaces the whole list
 * });
 * console.log(updated.uri, updated.cid); // same URI, new CID
 * ```
 *
 * @example `null` opens the badge to everyone; `[]` closes it
 * ```ts
 * import { updateBadgeDefinition } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `uri` is the definition's URI.
 * // No one can award the badge any more (awards already made are unchanged):
 * await updateBadgeDefinition(context, { definition: { uri }, allowedIssuers: [] });
 * // Anyone can award it. This is not the way to lock it:
 * await updateBadgeDefinition(context, { definition: { uri }, allowedIssuers: null });
 * ```
 */
export async function updateBadgeDefinition(
  context: SDKContext,
  input: UpdateBadgeDefinitionInput,
  options?: WriteOptions,
): Promise<StrongRef> {
  return runRecordPatch(context, DEFINITION_PATCH_SPEC, input, options, (build, parsed) => {
    const icon = parsed.icon ?? undefined;
    if (icon !== undefined) assertBadgeIconAllowed(build, "input.icon", icon);

    return {
      slots: [],
      media: {},
      extraBlobs: icon !== undefined && isBlob(icon),
      uploadExtra:
        icon === undefined
          ? undefined
          : () => {
              if (isBlobRef(icon)) return Promise.resolve(icon);
              return uploadField(build, "input.icon", icon);
            },
      buildRecord: (
        current: definition.Main,
        _media: object,
        uploaded: TypedBlobRef | undefined,
        _refOf: unknown,
        skipUpload: boolean,
      ) =>
        compact({
          ...patch.applyNullableFields(current, parsed, ["description"]),
          title: parsed.title ?? current.title,
          badgeType: parsed.badgeType ?? current.badgeType,
          // In the preview before the upload a new icon is already checked, and the stored one stands in.
          icon: resolvePatchedMedia(parsed.icon, current.icon, uploaded, skipUpload),
          allowedIssuers: patchedIssuers(parsed.allowedIssuers, current.allowedIssuers),
        }) as Omit<definition.Main, "$type">,
      toResult: (written) => written,
    };
  });
}

function patchedIssuers(
  input: readonly DidString[] | null | undefined,
  current: definition.Main["allowedIssuers"],
): definition.Main["allowedIssuers"] {
  if (input === undefined) return current;
  if (input === null) return undefined;
  return issuerEntries(input);
}
