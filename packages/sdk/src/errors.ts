import type { StrongRef } from "./internal/resolve-record-ref.js";

/**
 * The data passed to an operation cannot be used, so the SDK refused it. The message names the
 * operation, the field at fault and what to pass instead.
 *
 * @remarks
 * Nothing was written. Calling again with the same data fails the same way. It is also thrown when
 * the data turns out not to fit what it is about: a record of the wrong type behind a `uri`, or an
 * uploaded file the PDS found to be of a type the field does not allow (that upload is not rolled
 * back). When a schema refused the data, `cause` is its validation error, whose `issues` hold the
 * path of each problem.
 *
 * Extends `TypeError`, so code that catches that still works. Catch this class instead to tell bad
 * data, which an application can report to its user, from a bug: a context that is not set up for
 * the call (see {@link createSDKContext}) and a malformed `signer` are plain `TypeError`s, and so
 * are the runtime's own.
 */
export class InvalidInputError extends TypeError {
  override readonly name: string = "InvalidInputError";
}

/**
 * Base class of the errors thrown when the single request that writes records did not succeed.
 * Check `instanceof` against {@link WriteRejectedError}, {@link WriteOutcomeUnknownError} and
 * {@link WriteResultMismatchError} to tell them apart.
 */
export abstract class WriteError extends Error {
  /**
   * The URI and CID of every record the failed request tried to write, in request order: the new
   * records first, then any record it updated (with the CID the update would give it). For a delete,
   * the record with the CID it was guarded with; a delete without a CID guard lists nothing, because
   * a reference needs a CID.
   */
  readonly attempted: readonly StrongRef[];

  constructor(message: string, attempted: readonly StrongRef[], options?: ErrorOptions) {
    super(message, options);
    this.attempted = attempted;
  }
}

/**
 * The PDS answered with a client error (HTTP 4xx) and so did not apply any of the writes: no
 * record was created and none was changed. The request can be corrected and sent again; nothing
 * needs cleaning up, except any blobs uploaded before the write (see {@link uploadBlob}). The one
 * exception is a {@link RecordAlreadyExistsError} whose `cause` is a {@link WriteOutcomeUnknownError}
 * (a Certified Group Service read-back after a lost answer): the batch may have landed, so check
 * `attempted` before calling again.
 *
 * `status` and `code` are the HTTP status and the XRPC error code (for example `InvalidRequest`).
 * `cause` is the client's original error.
 *
 * @remarks
 * Concurrent changes (`InvalidSwap`): `applyWrites` cannot say "only if this record is absent" or
 * "only if it is unchanged". On the account's own repository, an operation that decides something
 * from what it read (whether a record exists, what a record holds) therefore reads the repository's
 * latest commit first, then those records, and asks the PDS to apply the write only if the
 * repository is still at that commit (`swapCommit`). A write that only replaces one record is
 * guarded by that record's own CID instead (`putRecord` with `swapRecord`), and fails only if that
 * record changed. Otherwise, if anything else wrote to the account in between, the PDS rejects the
 * whole request with `code` `"InvalidSwap"` and nothing is written. The `swapCommit` check is
 * coarse: an unrelated write to the same account (a post, a like, another call) causes it too, so
 * an account that writes often will see it now and then. Nothing is wrong with the input. The SDK
 * does not retry or merge; call again, which reads everything afresh. {@link RecordAlreadyExistsError}
 * has the same `code`, but calling again cannot fix a taken key: rule it out first.
 *
 * A call to an organization's repository (`{ repo: orgDid }`) that writes several records is one
 * `applyWrites` on the Certified Group Service (CGS), which has no per-record check, and a
 * repository-wide `swapCommit` would fail whenever any member wrote, so the SDK sends none. An
 * update there replaces whatever version of the record exists by then.
 *
 * A single update there is a `putRecord` with `swapRecord`, which fails with `InvalidSwap` when the
 * record changed. CGS gives the same answer to a member who updates a record it has no author row
 * for (one written before the group was registered or imported, or outside CGS), so there calling
 * again may never succeed: the message names both causes, and an admin can make the change.
 *
 * `swapCommit` in {@link WriteOptions} asks for the commit check on any write. A write refused
 * because the repository is no longer at that commit also has `code` `"InvalidSwap"`, but calling
 * again cannot help: get the repository's current commit (`com.atproto.sync.getLatestCommit`),
 * read again what the write is based on, and pass the new commit.
 */
export class WriteRejectedError extends WriteError {
  override readonly name: string = "WriteRejectedError";
  readonly status: number;
  readonly code: string | undefined;

  constructor(
    message: string,
    attempted: readonly StrongRef[],
    details: { status: number; code: string | undefined },
    options?: ErrorOptions,
  ) {
    super(message, attempted, options);
    this.status = details.status;
    this.code = details.code;
  }
}

/**
 * A record this call would have created already exists at its key, so nothing was written and the
 * existing record is unchanged.
 *
 * @remarks
 * `uri` is the URI of the record that is in the way. Extends {@link WriteRejectedError}, so code
 * that handles any rejected write handles this too. `status` and `code` are what the reference PDS
 * answers for a taken key (HTTP `400`, `InvalidSwap`); they have the same values when the SDK finds
 * the record itself before sending anything, in which case `attempted` is empty.
 *
 * The record can be reused instead: pass its `uri` where the input accepts `{ uri }`. An identical
 * keyed retry on the reference PDS (same content, including `createdAt`, so the same CID) is a
 * harmless no-op that returns the existing record instead of throwing this error.
 *
 * Through the Certified Group Service, and on the PDS after an unknown outcome from a batch write
 * at a caller-supplied key, a request that got no usable answer is read back, and a record at a
 * created key with another CID is reported as this error. Reading cannot prove the request was
 * refused: it may have landed and the record been changed since. The message then says so, and
 * `attempted` lists every record of the request to check.
 */
export class RecordAlreadyExistsError extends WriteRejectedError {
  override readonly name: string = "RecordAlreadyExistsError";
  readonly uri: string;

  constructor(
    message: string,
    uri: string,
    attempted: readonly StrongRef[],
    // What the reference PDS answers for a taken key; the same values when the SDK finds the
    // record itself before sending anything.
    details: { status: number; code: string | undefined } = { status: 400, code: "InvalidSwap" },
    options?: ErrorOptions,
  ) {
    super(message, attempted, details, options);
    this.uri = uri;
  }
}

/**
 * No usable answer came back (network failure, timeout, a server error or an unreadable response),
 * so it is not known whether the PDS applied the writes. `attempted` lists the URI and CID of every
 * record that may now exist or have changed; check them (for example with
 * `com.atproto.repo.getRecord`) before deciding what to do. The one exception is a delete function
 * (`deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`,
 * `deleteBadgeDefinition`, `deleteBadgeResponse`, `deleteAttachment`, `deleteContribution`,
 * `deleteContributorInformation`, `deleteRights`, `deleteMeasurement`, `deleteEvaluation`,
 * `deleteAcknowledgement`, `deleteLocation`, `deleteVocabularyTag`, `deleteWorkScopeTag`,
 * `deleteFeature`, `deleteFundingReceipt`, `deleteProfile`,
 * `deleteOrganization`, `unlike`, `unrepost`, `unfollowAccount`, `unfollowEntity`) called without
 * `cid`: its `attempted` is empty, because a reference needs a CID, and the message names the
 * record's URI. Calling a delete function again is safe, except `deleteProfile` and
 * `deleteOrganization` without `cid` (see below).
 *
 * @remarks
 * The SDK does not retry, and without a supplied `rkey` calling again is not safe: every record
 * gets a new key, so a second call duplicates every record if the first attempt had succeeded. This
 * covers
 * `createActivity`, `createRights`, `createContribution`, `createContributorInformation`,
 * `createLocation`, `createWorkScopeTag`, `createFeature`, `createCollection`, `createProject`,
 * `updateCollection`, `addCollectionItems`,
 * `addActivityToCollection`, `addActivityToProject`, `createAttachment`, `createMeasurement`,
 * `createEvaluation`, `createAcknowledgement`, `createFundingReceipt`, `createBadgeDefinition`,
 * `awardBadge`, `respondToBadgeAward`, `followAccount`, `followEntity`, `like` and `repost`. Check
 * `attempted`
 * first.
 *
 * `updateProfile`, `updateOrganization`, `updateActivity`, `updateProject`, `updateAttachment`,
 * `updateContribution`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`,
 * `updateMeasurement`, `updateEvaluation`, `updateAcknowledgement`, `updateLocation`,
 * `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature` and `updateFundingReceipt` are not safe to repeat either,
 * for another reason: a repeat reads the stored record again and applies your patch to it, so it
 * applies the change a second time if the first attempt succeeded, and creates any new
 * supporting records (new locations, tags or Activities) again under new keys. Read the record
 * with `com.atproto.repo.getRecord` first.
 *
 * Every create operation called with a supplied `rkey` is safe to repeat while the record at that
 * key exists: an atomic create either creates all its records or fails with
 * {@link RecordAlreadyExistsError} because the record at that key exists, most likely from the
 * first attempt. If that record was deleted in between, a retry creates new supporting records next
 * to those the first attempt wrote. Check that URI and compare its CID with `attempted` before
 * relying on the records (see {@link CreateOptions}).
 *
 * `deleteProfile` and `deleteOrganization` are safe to repeat only when called with `cid`. Without
 * it, if the first attempt deleted the record and another writer has since created a new one at
 * `self`, a repeat deletes that one too. Read the record with `com.atproto.repo.getRecord` first and
 * pass its `cid` only if you intend to delete that version.
 *
 * Calling again is safe for these, because they only create what is absent:
 * - `createProfile` and `createVocabularyTag`: their keys are fixed or chosen by the call (a
 *   vocabulary tag's `<category>.<key>`, or a supplied `rkey`). A retry either creates the record
 *   or is refused because it exists, most likely from the first attempt. For `createVocabularyTag`,
 *   such a refusal only shows that one key is taken, so check each URI in `attempted`; a retry that
 *   races the first write can throw this error again.
 * - `createOrganization`: it reads its organization, which has a fixed key, before every attempt,
 *   so a retry either creates everything or is refused because the organization exists.
 * - `deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`,
 *   `deleteBadgeDefinition`, `deleteBadgeResponse`, `deleteAttachment`, `deleteContribution`,
 *   `deleteContributorInformation`, `deleteRights`, `deleteMeasurement`, `deleteEvaluation`,
 *   `deleteAcknowledgement`, `deleteLocation`, `deleteVocabularyTag`, `deleteWorkScopeTag`,
 *   `deleteFeature`, `deleteFundingReceipt`, `unlike`, `unrepost`,
 *   `unfollowAccount` and `unfollowEntity`: they only delete, see their TSDoc.
 * - `removeCollectionItems`: it only removes. A retry reads the Collection again and writes nothing
 *   (`removed: 0`) if the first attempt removed the items, or is refused with `"InvalidSwap"` if
 *   you passed `collection.cid` and the first attempt changed the Collection.
 */
export class WriteOutcomeUnknownError extends WriteError {
  override readonly name = "WriteOutcomeUnknownError";
}

/**
 * The PDS applied the writes but reported different URIs or CIDs than the SDK computed. Records
 * that were written with references to each other (an Activity and its rights, for example) may
 * therefore point at CIDs that do not match what is stored. `attempted` holds the references the
 * SDK computed and `reported` the ones the PDS returned, both in request order. Compare them and
 * inspect what was stored before calling again.
 */
export class WriteResultMismatchError extends WriteError {
  override readonly name = "WriteResultMismatchError";
  readonly reported: readonly StrongRef[];

  constructor(message: string, attempted: readonly StrongRef[], reported: readonly StrongRef[]) {
    super(message, attempted);
    this.reported = reported;
  }
}

/**
 * The SDK could not obtain a service-auth token (`com.atproto.server.getServiceAuth`) from the
 * signed-in account's PDS before sending a request to the Certified Group Service.
 *
 * @remarks
 * The request that needed this token was not sent to CGS, so nothing was written. Blobs uploaded
 * earlier in the call stay uploaded (an operation uploads its Blobs before it asks for the token to
 * write the records). `lxm` names the CGS XRPC method that needed the token (for example
 * `"app.certified.group.repo.applyWrites"`), and `cause` holds the PDS client's error. With OAuth the
 * usual cause is a session without the `rpc:` scope for that method; the message gives the scope.
 */
export class ServiceAuthError extends Error {
  override readonly name: string = "ServiceAuthError";
  /** The CGS XRPC method NSID for which the service-auth token was requested. */
  readonly lxm: string;

  constructor(message: string, lxm: string, options?: ErrorOptions) {
    super(message, options);
    this.lxm = lxm;
  }
}

/**
 * The SDK refused an operation before sending any write because a protocol permission rule was not
 * met (for example, the repository being written to is not in a badge definition's `allowedIssuers`
 * or is not the recipient of a badge award).
 *
 * @remarks
 * Nothing was written. Unlike {@link WriteRejectedError}, this refusal comes from the SDK's own
 * pre-write check rather than an HTTP 403 from the PDS or CGS.
 */
export class PermissionError extends Error {
  override readonly name: string = "PermissionError";
}

/**
 * The signer threw, or returned a signature the SDK could see was unusable, so it stopped before
 * writing any record.
 *
 * @remarks
 * Thrown while preparing a record for a context created with a `signer` (see {@link createSDKContext}),
 * and by `signRecord` in `@hypercerts-org/sdk/signature`. `key` is the signer's key reference, and
 * `message` says what was wrong and what to change. A signer must return a raw 64-byte (`r` then
 * `s`) low-S ECDSA signature over SHA-256 of the CID bytes. `cause` holds the error the signer
 * threw, if it threw one.
 *
 * What the SDK can see depends on the key. Every signature must be 64 bytes. Only for a `did:key`
 * is the signature also verified against the key and checked for low-S; for a `did:web` or
 * `did:plc` key the SDK makes no network call, so a wrong key or a high-S signature is not
 * detected, and no `SignatureError` is thrown for it. A `did:key` of a type atproto does not
 * support (anything but secp256k1 and P-256, such as Ed25519) is not a `SignatureError`: the
 * signer is refused with a `TypeError` when it is set up.
 *
 * Nothing was written. Blobs uploaded before the failure stay uploaded: the SDK uploads a record's
 * files just before it signs that record, and does not undo uploads. Fix the signer (a KMS that
 * returns DER signatures is a likely cause, and for a `did:key` so are high-S ones) and call again;
 * the SDK does not retry.
 */
export class SignatureError extends Error {
  override readonly name: string = "SignatureError";
  /** The signer's key reference, for example `did:web:app.example#signing-key`. */
  readonly key: string;

  constructor(message: string, details: { readonly key: string }, options?: ErrorOptions) {
    super(message, options);
    this.key = details.key;
  }
}

/**
 * Why a read the SDK makes before a write (a referenced record, its PDS, the repository's latest
 * commit, or whether a chosen key is free) failed:
 * - `"not_found"`: the record or DID document does not exist, or the DID is gone (HTTP 404 or 410);
 * - `"invalid"`: retrying will not help. The record or DID document is malformed or does not match
 *   what the operation requires, or the request was refused for good: an HTTP 4xx other than 408,
 *   425 or 429 (for example 401 or 403), or a request the application's `fetch` refused with a 4xx
 *   status (as `safeFetchWrap` does for a forbidden protocol or port);
 * - `"unavailable"`: the failure may be temporary: a network error (including a failed DNS lookup),
 *   a timeout, a 5xx, a rate limit (429), or a failure that carries no HTTP status. This includes
 *   an address the application's `fetch` blocked without a status: `safeFetchWrap` rejects a
 *   private or loopback IP address the way a network error looks, so the SDK cannot tell the two
 *   apart and a retry fails again.
 */
export type RecordResolutionReason = "not_found" | "invalid" | "unavailable";

/**
 * The SDK could not read or resolve a referenced record (or the PDS hosting it) before sending a
 * write.
 *
 * @remarks
 * Nothing was written. Check `reason`: only `"unavailable"` is worth retrying; `"not_found"` and
 * `"invalid"` fail again the same way. `target` is the AT-URI or DID that could not be resolved:
 * when the PDS of a record's owner cannot be found, it is the owner's DID, not the record's URI.
 */
export class RecordResolutionError extends Error {
  override readonly name: string = "RecordResolutionError";
  /** The record AT-URI or DID that could not be resolved. */
  readonly target: string;
  /** Why resolution failed. See {@link RecordResolutionReason}. */
  readonly reason: RecordResolutionReason;

  constructor(
    message: string,
    details: { readonly target: string; readonly reason: RecordResolutionReason },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.target = details.target;
    this.reason = details.reason;
  }
}
