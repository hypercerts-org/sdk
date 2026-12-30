import { type CidString, l, type RecordKeyString } from "@atproto/lex";
import * as organization from "@hypercerts-org/lexicon/app/certified/actor/organization";
import * as profile from "@hypercerts-org/lexicon/app/certified/actor/profile";
import { type ProfileInput, profileKind } from "../actor/create-profile.js";
import type { SDKContext } from "../context.js";
import {
  InvalidInputError,
  RecordAlreadyExistsError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "../errors.js";
import { type BuildContext, createBuildContext, parseInput } from "../internal/build-context.js";
import { strictObject } from "../internal/input.js";
import type { StoredRecord, StrongRef } from "../internal/resolve-record-ref.js";
import { readOptionalSingleton, singletonUri } from "../internal/singleton.js";
import {
  type NewSlot,
  planNew,
  prepareSlots,
  recordRef,
  referencedResults,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { readHeadGuard, submitWrites } from "../internal/submit-writes.js";
import type { CreateOptions } from "../write-options.js";
import { type OrganizationInput, organizationKind } from "./build-organization.js";

const OPERATION = "createOrganization";

// Why a repeat call after an unknown outcome cannot duplicate the new locations, which have
// generated keys: see `retrySafeReason`.
const RETRY_SAFE_REASON =
  "the call reads the organization first, so a repeat call either creates everything or fails because the organization already exists";

/** The input of {@link createOrganization}. */
export interface CreateOrganizationInput {
  /** The organization's own metadata. See {@link OrganizationInput}. */
  organization: OrganizationInput;
  /**
   * The data to create the account's profile from, used only if the account has no profile. An
   * existing profile is reused unchanged and this is ignored, apart from being validated: it is
   * never an update, and its `avatar` and `banner` are not uploaded. Required when the account has
   * no profile. See {@link ProfileInput}.
   */
  profileIfMissing?: ProfileInput | undefined;
}

/**
 * The result of {@link createOrganization}. Its `uri` and `cid` are those of the new organization
 * record.
 *
 * @remarks
 * `location` and `additionalLocations` mirror the input: `additionalLocations[i]` belongs to the
 * input entry at the same index, whether it was created or reused. Filter on `created` for only the
 * records this call wrote.
 */
export interface CreateOrganizationResult extends StrongRef {
  /**
   * The account's profile. `created` is `true` when this call wrote it from `profileIfMissing`,
   * `false` when the account already had one, which is unchanged; its `cid` is then the one the SDK
   * read.
   */
  profile: SupportingRecordRef;
  /** The primary location, when the input had `location`. */
  location?: SupportingRecordRef;
  /** The additional locations, in input order, when the input had `additionalLocations`. */
  additionalLocations?: readonly SupportingRecordRef[];
  /**
   * The document the input's `longDescription` pointed at, with the CID that was stored. Present
   * only for a `{ uri }` description; `created` is `false`.
   */
  longDescription?: SupportingRecordRef;
}

/**
 * The account already has an organization record, so `createOrganization` did not write one.
 *
 * @remarks
 * Nothing was written: the existing organization is untouched. `uri` is the existing record and
 * `attempted` is empty, because this call wrote nothing. The first read usually finds the record,
 * before anything is uploaded; if another writer creates it while the call is running, it is found
 * after the uploads, and the uploaded blobs are not rolled back.
 * Extends {@link RecordAlreadyExistsError}, which extends {@link WriteRejectedError}, so code that
 * handles either also handles this; `status` is `400` and `code` is `InvalidSwap`, as the PDS
 * reports a taken key.
 *
 * The one exception is a CGS write that got no usable answer and whose read-back found the
 * organization: it is then not proven that the call wrote nothing, so the message says so and
 * `attempted` lists the call's records (see {@link RecordAlreadyExistsError}).
 */
export class OrganizationAlreadyExistsError extends RecordAlreadyExistsError {
  override readonly name = "OrganizationAlreadyExistsError";
}

const inputSchema = strictObject({
  organization: l.unknown(),
  profileIfMissing: l.optional(l.unknown()),
});

/**
 * Creates the account's organization record (`app.certified.actor.organization`), and its profile
 * if it has none, in one atomic write.
 *
 * @remarks
 * An account has at most one organization record and one profile, both at the key `self`. The SDK
 * reads both from the account's PDS before it uploads or writes anything:
 * - The account already has an organization: {@link OrganizationAlreadyExistsError}. Nothing is
 *   overwritten, merged or updated (use {@link updateOrganization} to change an existing one).
 * - The account has a profile: it is reused exactly as it is. `profileIfMissing` is not applied to
 *   it, and its `avatar` and `banner` are not uploaded.
 * - The account has no profile and `profileIfMissing` is set: the profile is created from it, in
 *   the same write.
 * - The account has no profile and `profileIfMissing` is not set: a {@link InvalidInputError}. The
 *   SDK does not create an empty profile. An explicit `profileIfMissing: {}` is data, and creates
 *   one with only its `createdAt`.
 *
 * A read that fails for any reason other than "the record does not exist" (a network error, a
 * server error, a refused permission) throws; it is never taken as "absent".
 *
 * Each location (`location`, and each of `additionalLocations`) is the data of a new location or
 * `{ uri }` of an existing `app.certified.location` record, which is read to learn its CID and
 * reused unchanged. A bare URI string is not accepted. `longDescription` takes a string, a
 * {@link LeafletDocumentInput | Leaflet document} stored inline, or `{ uri }` of an existing
 * record. The SDK stores a reference to that record. The primary location may repeat in
 * `additionalLocations`, and the SDK does not notice. `createdAt` defaults to the time of the call.
 *
 * The new profile (if any), the new locations and the organization are created in a single
 * `com.atproto.repo.applyWrites` request, which the PDS commits as a whole: all of them exist
 * afterwards, or none does. One write holds at most 200 records.
 *
 * Concurrent changes: in your own repository the write is conditional on the account not having
 * changed since the profile and the organization were read, so another call creating either one in
 * the meantime cannot make the decision "reuse or create the profile" stale. If it did change, this
 * throws {@link WriteRejectedError} with `code` `"InvalidSwap"`; see there. (Through CGS no such
 * guard is sent, and the fixed keys catch a concurrent creation instead, see below.) When the
 * account has an organization by then (another writer created it), the SDK reads it again and
 * throws {@link OrganizationAlreadyExistsError} instead.
 *
 * The order is: validate the input, read the latest commit (in your own repository), read the
 * profile and the organization, read the existing records the input points at, upload blobs, write.
 * An invalid input, an existing organization found by the first read, a missing profile without
 * `profileIfMissing`, a read that fails, or too many records stops before any upload. Blobs (a
 * `Blob` or `File` logo, a new location's `{ blob }`, and the profile's images when the profile is
 * created) are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}. A `TypedBlobRef` in a media field reuses a blob that must already exist in
 * the repository written to, is validated against the field's limits, and skips the upload;
 * same-repository reuse only, with no cross-repository fetch or copy.
 *
 * The organization record has the fixed key `self` (lexicon key rule `literal:self`), so
 * `options.rkey` is not accepted: supplying any `rkey` throws `InvalidInputError` before any
 * request is sent. The profile, when created, is also at `self`.
 *
 * The OAuth session needs `create` on `app.certified.actor.organization`, and on
 * `app.certified.actor.profile` and `app.certified.location` when this call creates them. Unlike
 * {@link createProfile}, no `update` permission is needed.
 *
 * This creates records in the repository the client is signed in to, or with `{ repo }` in an
 * organization's. It does not create accounts and does not register or create groups.
 *
 * With `{ repo: orgDid }` the profile, the organization and any new locations are created in the
 * organization's repository in one atomic `applyWrites` through the Certified Group Service. The
 * `swapCommit` that guards the account's own repository against a concurrent write is not sent by
 * default, because any member's write to the group would fail it (pass `swapCommit` to send one,
 * see {@link WriteOptions}). A concurrent
 * creation of the organization is still caught, because both records have a fixed key: the loser
 * gets {@link OrganizationAlreadyExistsError}, and nothing it tried to write, the profile included,
 * is stored.
 *
 * Through CGS the signed-in account (or the API key's member) must have the `admin` role: CGS allows
 * only an admin to create `app.certified.actor.profile` and `app.certified.actor.organization`
 * records, so a member's call is refused with HTTP 403 ({@link WriteRejectedError}). The SDK does
 * not check the role. CGS refuses the whole request when it refuses one write, so nothing is
 * written, including new locations, which are not admin-only.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the records are created in that account's repo.
 * @param input - The organization and the fallback profile. See {@link CreateOrganizationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: not accepted; the organization's key is fixed to `self`.
 * @returns The organization's URI and CID, the profile's with whether it was created or reused,
 * and the locations. See {@link CreateOrganizationResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a `TypedBlobRef` whose MIME
 * type or size the target field does not allow, or a value the lexicons do not allow, a location
 * that is a bare string or a `{ uri }` of another record type, `{ uri }` combined with record
 * fields, `rkey` is supplied (the organization's key is fixed to `self`), more new records than one
 * write holds, or the account has no profile and `profileIfMissing` is not set. The message names
 * the field. Nothing was written. Blobs may already have been uploaded when a lexicon rule rejects
 * a record.
 * @throws {@link RecordResolutionError} If the latest commit, the profile, the organization or an
 * existing record the input points at cannot be read, or the organization's PDS cannot be found.
 * `reason` says whether retrying can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or an upload fails. Nothing was written.
 * @throws {@link OrganizationAlreadyExistsError} If the account already has an organization.
 * Nothing was written. If another writer created it while the call was running, blobs uploaded
 * earlier in the call are not rolled back.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the write (HTTP 4xx). Through CGS
 * that includes HTTP 403 for a member who is not an admin: calling again does not help until the
 * account has the `admin` role. With `code` `"InvalidSwap"` the repository changed after it was
 * read; call again. If the change was another writer creating the organization,
 * {@link OrganizationAlreadyExistsError} is thrown instead.
 * {@link OrganizationAlreadyExistsError} has the same `code` but is not retryable: rule out
 * `instanceof RecordAlreadyExistsError` first.
 * With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 * calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from the PDS. Calling again
 * is safe even though new locations get fresh record keys: the write is one commit
 * and the call reads the organization first, so it either creates everything or throws
 * {@link OrganizationAlreadyExistsError}, and never makes a second set of locations or profile.
 * That error does not prove the first attempt succeeded: another admin may have created the
 * organization, and then the first attempt's profile and locations were not written. Reconcile with
 * `attempted` of the first error (for example with `com.atproto.repo.getRecord`) before relying on
 * them.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example Creating an organization and, if the account has none, its profile
 * ```ts
 * import { createOrganization } from "@hypercerts-org/sdk/organization";
 *
 * // `context` comes from createSDKContext; `logoFile` is a File, for example from an
 * // <input type="file">.
 * const { uri, profile, location } = await createOrganization(context, {
 *   organization: {
 *     legalName: "Phobjikha Conservation Society",
 *     organizationType: ["ngo"],
 *     urls: [{ url: "https://example.org/donate", label: "Donate" }],
 *     logo: logoFile, // uploaded; a URL string would be stored as it is
 *     longDescription: "We plant native trees in the Phobjikha valley.",
 *     location: {
 *       lpVersion: "1.0",
 *       srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
 *       locationType: "country-code",
 *       location: { string: "BT" },
 *     }, // created
 *     additionalLocations: [
 *       { uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" }, // reused
 *     ],
 *   },
 *   // Used only if the account has no profile yet; ignored (and its images not uploaded) otherwise.
 *   profileIfMissing: { displayName: "Phobjikha Conservation", avatar: "https://example.org/a.png" },
 * });
 * console.log(uri); // at://<did>/app.certified.actor.organization/self
 * console.log(profile.created); // false when the account already had a profile
 * ```
 *
 * @example An organization already exists
 * ```ts
 * import { createOrganization, OrganizationAlreadyExistsError } from "@hypercerts-org/sdk/organization";
 *
 * try {
 *   await createOrganization(context, { organization: { legalName: "Acme" } });
 * } catch (error) {
 *   if (!(error instanceof OrganizationAlreadyExistsError)) throw error;
 *   // Nothing was written. Use updateOrganization to change an existing organization.
 *   console.log(error.uri);
 * }
 * ```
 *
 * @example A fixed-key record rejects `rkey`
 * ```ts
 * import { createOrganization } from "@hypercerts-org/sdk/organization";
 *
 * // InvalidInputError: the organization's lexicon fixes its key to self.
 * await createOrganization(
 *   context,
 *   { organization: { legalName: "Acme" }, profileIfMissing: { displayName: "Acme" } },
 *   { rkey: "acme" },
 * );
 * ```
 *
 * @example A missing profile needs `profileIfMissing`
 * ```ts
 * import { createOrganization } from "@hypercerts-org/sdk/organization";
 *
 * // InvalidInputError if the account has no profile: the SDK does not create an empty one.
 * await createOrganization(context, { organization: { legalName: "Acme" } });
 * ```
 *
 * @example Reusing an existing location takes `{ uri }`, not a string
 * ```ts
 * import { createOrganization } from "@hypercerts-org/sdk/organization";
 *
 * await createOrganization(context, {
 *   organization: {
 *     location: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8", // InvalidInputError
 *   },
 *   profileIfMissing: { displayName: "Acme" },
 * });
 * ```
 *
 * @example Calling again when the repository changed in between
 * ```ts
 * import {
 *   createOrganization,
 *   RecordAlreadyExistsError,
 *   WriteRejectedError,
 * } from "@hypercerts-org/sdk/organization";
 *
 * try {
 *   return await createOrganization(context, input);
 * } catch (error) {
 *   if (
 *     error instanceof WriteRejectedError &&
 *     error.code === "InvalidSwap" &&
 *     // OrganizationAlreadyExistsError has the same code, but calling again cannot fix it.
 *     !(error instanceof RecordAlreadyExistsError)
 *   ) {
 *     // Another write to the account landed between the reads and the write. Nothing was written,
 *     // so it is safe to call again; everything is read afresh.
 *     return await createOrganization(context, input);
 *   }
 *   throw error;
 * }
 * ```
 */
export async function createOrganization(
  context: SDKContext,
  input: CreateOrganizationInput,
  options?: CreateOptions,
): Promise<CreateOrganizationResult> {
  const build = createBuildContext(context, OPERATION, options);
  const { organization: organizationSlot, fallback } = planInput(build, input, options?.rkey);

  const start = await readStartingPoint(build);
  if (start.organization !== undefined) throw organizationExists(start.organization.ref.uri);
  const profilePlan = planProfile(build, start.profile, fallback);

  // A reused profile is not in the write, so its images are never uploaded.
  // The organization and profile keys are `self`, and the organization was found absent above, so
  // the keys are not checked again here.
  const { created, refOf } = await prepareSlots(
    build,
    profilePlan.kind === "created" ? [profilePlan.slot, organizationSlot] : [organizationSlot],
    { checkKeys: false },
  );

  // The organization has a fixed key and was found absent above, and the write is atomic, so
  // calling again after an unknown outcome creates everything or finds the organization, and never
  // makes a copy.
  try {
    await submitWrites(build, [...created.values()], {
      swapCommit: start.head,
      retrySafe: true,
      retrySafeReason: RETRY_SAFE_REASON,
    });
  } catch (error) {
    throw await explainLostRace(build, error);
  }

  return {
    ...refOf(organizationSlot),
    profile:
      profilePlan.kind === "created"
        ? recordRef(profilePlan.slot, created, refOf)
        : { ...profilePlan.ref, created: false },
    ...referencedResults(organizationSlot, created, refOf),
  };
}

// Validates everything the caller passed before any request is sent, the fallback profile included
// even when it ends up unused, so an input error does not depend on the account's state.
function planInput(
  build: BuildContext,
  input: unknown,
  rkey?: RecordKeyString,
): { organization: NewSlot; fallback: NewSlot | undefined } {
  const parsed = parseInput(build, "input", inputSchema, input);
  return {
    organization: planNew(build, "organization", organizationKind, parsed.organization, rkey),
    fallback:
      parsed.profileIfMissing === undefined
        ? undefined
        : planNew(build, "profileIfMissing", profileKind, parsed.profileIfMissing),
  };
}

interface StartingPoint {
  /** The head the write is conditional on; undefined when the target does not guard with it. */
  head: CidString | undefined;
  profile: StoredRecord | undefined;
  organization: StoredRecord | undefined;
}

// What the write is based on. The head is read first, so a change to either record after it moves
// the head past the one the write is conditional on: see `WriteTarget.readHead`. A target that does
// not guard with the head (a group's repo) reads none: the fixed keys of the profile and the
// organization catch a concurrent creation there. The caller's `swapCommit` replaces the head read.
async function readStartingPoint(build: BuildContext): Promise<StartingPoint> {
  const head = await readHeadGuard(build);
  const [profileRecord, organizationRecord] = await Promise.all([
    readOptionalSingleton(build, profile.main.$type),
    readOptionalSingleton(build, organization.main.$type),
  ]);
  return { head, profile: profileRecord, organization: organizationRecord };
}

type ProfilePlan = { kind: "reused"; ref: StrongRef } | { kind: "created"; slot: NewSlot };

// Reuse the profile the account has, or create it from the fallback.
function planProfile(
  build: BuildContext,
  existingProfile: StoredRecord | undefined,
  fallback: NewSlot | undefined,
): ProfilePlan {
  if (existingProfile !== undefined) return { kind: "reused", ref: existingProfile.ref };
  if (fallback === undefined) throw missingProfile(singletonUri(build, profile.main.$type));
  return { kind: "created", slot: fallback };
}

// A swap rejection can mean another writer created the organization after it was read. Nothing was
// written, so look once more: if it exists now, report that instead of the generic rejection. Any
// other outcome, including a failed look, keeps the original error.
async function explainLostRace(build: BuildContext, error: unknown): Promise<unknown> {
  if (!(error instanceof WriteRejectedError) || error.code !== "InvalidSwap") return error;
  try {
    const found = await readOptionalSingleton(build, organization.main.$type);
    if (found === undefined) return error;
    // After a lost answer (a CGS read-back) it is not proven that nothing was written: keep the
    // message that says so, and the attempted references, instead of the definite one below.
    if (error.cause instanceof WriteOutcomeUnknownError) {
      const { status, code, attempted, cause } = error;
      return new OrganizationAlreadyExistsError(
        error.message,
        found.ref.uri,
        attempted,
        { status, code },
        { cause },
      );
    }
    return organizationExists(found.ref.uri);
  } catch {
    return error;
  }
}

function organizationExists(uri: string): OrganizationAlreadyExistsError {
  return new OrganizationAlreadyExistsError(
    `${OPERATION}: the account already has an organization (${uri}), so nothing was written and the existing one is unchanged. ${OPERATION} only creates an organization; it never overwrites one. Use updateOrganization to change an existing organization.`,
    uri,
    [],
  );
}

function missingProfile(uri: string): InvalidInputError {
  return new InvalidInputError(
    `${OPERATION}: the account has no profile (${uri} does not exist) and the input has no profileIfMissing to create one from, so nothing was uploaded or written. Pass profileIfMissing with the profile's data (for example { displayName: "Acme" }), or create the profile first with createProfile.`,
  );
}
