import { type DidString, l, type TypedBlobRef } from "@atproto/lex";
import * as definition from "@hypercerts-org/lexicon/app/certified/badge/definition";
import * as certifiedDefs from "@hypercerts-org/lexicon/app/certified/defs";
import type { BuildContext } from "../internal/build-context.js";
import { type StandaloneCreator, standaloneCreatorOf } from "../internal/create-record.js";
import { blobOrRef, optionalText } from "../internal/input.js";
import { assertBlobAllowed, type BlobInput, isBlobRef, uploadField } from "../internal/media.js";
import { type RecordKind, recordKind } from "../internal/record-kind.js";

/** The data of a new `app.certified.badge.definition` record. */
export interface BadgeDefinitionInput {
  /** The badge's display title. At most 256 characters. */
  title: string;
  /**
   * The category of the badge, for example `endorsement`, `verification`, `participation`,
   * `certification`, `affiliation` or `recognition`. Any other value is accepted. At most 100
   * characters.
   */
  badgeType: string;
  /** A short statement of what the badge represents. At most 500 graphemes. */
  description?: string | undefined;
  /**
   * The badge's icon: a PNG, JPEG, WebP or SVG `Blob` or `File` of at most 1 MiB that the SDK
   * uploads, or a `TypedBlobRef` of a blob already in the target repository that is reused without
   * uploading (pass the inner ref). A URL is not accepted: the lexicon stores only a blob
   * reference.
   */
  icon?: BlobInput | undefined;
  /**
   * The accounts allowed to award the badge, as DIDs, at most 100. Left out: anyone may award it.
   * An empty array: no one may. {@link awardBadge} checks the signed-in account against this list.
   */
  allowedIssuers?: readonly string[] | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

// `icon` is a blob field of the definition itself, not a wrapper object like the images of the
// other records, so `mediaValue` does not apply and the reference is stored as it is. The lexicon
// decides which types and sizes an icon may have, so the check runs the definition's own schema.
export function assertBadgeIconAllowed(build: BuildContext, field: string, value: BlobInput): void {
  assertBlobAllowed(build, field, value, "used as a badge icon", (icon) =>
    definition.main.safeValidate({
      $type: definition.main.$type,
      title: "icon check",
      badgeType: "icon check",
      createdAt: build.createdAt,
      icon,
    }),
  );
}

const uploadIcon = Object.assign(
  (build: BuildContext, field: string, value: BlobInput): Promise<TypedBlobRef> => {
    assertBadgeIconAllowed(build, field, value);
    return isBlobRef(value) ? Promise.resolve(value) : uploadField(build, field, value);
  },
  {
    validate: (build: BuildContext, field: string, value: unknown) => {
      assertBadgeIconAllowed(build, field, value as BlobInput);
    },
  },
);

/** The lexicon's DID objects for the plain DIDs of an `allowedIssuers` input. */
export const issuerEntries = (dids: readonly DidString[]) =>
  dids.map((did) => certifiedDefs.did.build({ did }));

export const badgeDefinitionKind: RecordKind<BadgeDefinitionInput> = recordKind(
  definition.main,
  {
    title: l.string(),
    badgeType: l.string(),
    description: optionalText,
    icon: l.optional(blobOrRef),
    allowedIssuers: l.optional(l.array(l.string({ format: "did" }))),
  },
  {
    icon: uploadIcon,
    allowedIssuers: (_build, _field, dids: DidString[]) => Promise.resolve(issuerEntries(dids)),
  },
);

/**
 * Creates a badge definition (`app.certified.badge.definition`) in the authenticated account's repo.
 *
 * @remarks
 * A definition says what a badge is and who may award it; {@link awardBadge} then awards it to an
 * account or a record. The record key is a new TID chosen by the SDK, or `options.rkey` when
 * supplied (the lexicon key rule is `tid`, so a supplied key must be a valid TID; an invalid key
 * throws `InvalidInputError` before any request, and a taken key throws
 * `RecordAlreadyExistsError`), and `createdAt` defaults to the time of the call. Nothing is
 * deduplicated: calling this twice creates two definitions. Change a definition later with {@link
 * updateBadgeDefinition} and remove it with {@link deleteBadgeDefinition}; awards already made pin
 * the version they were made with.
 *
 * `allowedIssuers` takes plain DIDs. The SDK stores them as the lexicon's DID objects and does not
 * check that the accounts exist. Left out, anyone may award the badge; an empty array means no one
 * may. The signed-in account does not have to be on the list to create the definition, only to
 * award it.
 *
 * `badgeType` is free text; values outside the lexicon's known set (`endorsement`, `verification`,
 * `participation`, `certification`, `affiliation`, `recognition`) are accepted.
 *
 * `icon` is uploaded before the record is written when it is a `Blob`/`File`. The SDK checks its
 * type and size against the lexicon (PNG, JPEG, WebP or SVG, at most 1 MiB) first, so a value the
 * record would reject is not uploaded. Blobs are uploaded before the write and are not rolled back
 * if it fails; see {@link uploadBlob}. A `TypedBlobRef` icon reuses a blob that must already exist
 * in the target repository, validates it against the icon limits first, and skips the upload;
 * same-repository reuse only, with no cross-repository fetch or copy.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The definition's data. See {@link BadgeDefinitionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an invalid `rkey`, an
 * `allowedIssuers` entry that is not a DID, an `icon` that is not a PNG, JPEG, WebP or SVG of at
 * most 1 MiB, or a value the lexicon does not allow (for example a `title` over 256 characters).
 * Nothing was written. Blobs may already have been uploaded when a lexicon rule other than the
 * icon's rejects the record.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or the icon upload fails.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { createBadgeDefinition } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `iconFile` is a File, for example from an
 * // <input type="file">.
 * const definition = await createBadgeDefinition(context, {
 *   title: "Verified steward",
 *   badgeType: "verification",
 *   description: "Confirmed to manage the land they report on.",
 *   icon: iconFile,
 *   allowedIssuers: ["did:plc:abc123"],
 * });
 * console.log(definition.uri, definition.cid);
 * ```
 *
 * @example Who may award the badge
 * ```ts
 * import { createBadgeDefinition } from "@hypercerts-org/sdk/badge";
 *
 * await createBadgeDefinition(context, { title: "Supporter", badgeType: "recognition" }); // anyone
 * await createBadgeDefinition(context, {
 *   title: "Retired",
 *   badgeType: "recognition",
 *   allowedIssuers: [], // no one: the badge can be defined but never awarded
 * });
 * ```
 */
export const createBadgeDefinition: StandaloneCreator<BadgeDefinitionInput> = standaloneCreatorOf(
  "createBadgeDefinition",
  badgeDefinitionKind,
);
