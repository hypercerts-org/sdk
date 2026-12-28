import { asAtUriString } from "@atproto/lex";
import * as defs from "@hypercerts-org/lexicon/app/certified/defs";
import * as entityFollow from "@hypercerts-org/lexicon/app/certified/graph/entityFollow";
import * as follow from "@hypercerts-org/lexicon/app/certified/graph/follow";
import { deleterOf } from "../internal/delete-record.js";
import {
  accountCreateInput,
  type FollowAccountInput,
  type RecordActionInput,
  recordCreateInput,
  type SocialAction,
  type UnfollowAccountInput,
  type UnfollowEntityInput,
  undoCollectionHint,
} from "./action.js";
import { createAction } from "./run-action.js";

const followAccountAction: SocialAction<FollowAccountInput> = {
  names: { create: "followAccount" },
  schema: follow.main,
  createInput: accountCreateInput,
  subject: (_context, { subject }) => subject.did,
};

const followEntityAction: SocialAction<RecordActionInput> = {
  names: { create: "followEntity" },
  schema: entityFollow.main,
  createInput: recordCreateInput,
  // The URI only: no CID, so the follow keeps pointing at the record when it is updated.
  subject: (_context, { subject }) => defs.recordSubject.build({ uri: asAtUriString(subject.uri) }),
};

/**
 * Follows an account: creates an `app.certified.graph.follow` record in the authenticated
 * account's repo.
 *
 * @remarks
 * `subject.did` is the account being followed, a plain DID stored as given. It is never looked up:
 * ATProto lets a DID dangle, so the SDK does not check that the account exists or has a Certified
 * profile. The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the
 * lexicon key rule is `tid`, so a supplied key must be a valid TID; an invalid key throws
 * `InvalidInputError` before any request, and a taken key throws `RecordAlreadyExistsError` without
 * overwriting the existing record), and `createdAt` defaults to the time of the call.
 *
 * Nothing is deduplicated: calling this again for an account that is already followed creates a
 * second follow record. {@link unfollowAccount} deletes only the record whose URI it is given, so
 * each duplicate has to be undone with its own URI.
 *
 * `via` is optional: `{ uri }` of a record through which the account was found (a starter pack, for
 * example). The SDK reads it to pin its current version. See {@link ActionOptions}.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The account to follow and optional `createdAt` and `via`. See
 * {@link FollowAccountInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the follow's record key; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a `subject.did` that is not a
 * DID (a handle, for example), a `via.uri` that is not a record URI, an invalid `rkey`, or a
 * `createdAt` the lexicon rejects. Nothing was written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link RecordResolutionError} If the `via` record cannot be read. `reason` says whether
 * retrying can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated. Nothing was written.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx), for example because
 * the session may not create `app.certified.graph.follow` records.
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not
 * safe to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling
 * again is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { followAccount } from "@hypercerts-org/sdk/social";
 *
 * // `context` comes from createSDKContext.
 * const follow = await followAccount(context, { subject: { did: "did:plc:abc123" } });
 * console.log(follow.uri); // at://<your DID>/app.certified.graph.follow/<tid>
 * ```
 *
 * @example A handle is not an account identifier here
 * ```ts
 * import { followAccount } from "@hypercerts-org/sdk/social";
 *
 * // InvalidInputError: `subject.did` must be a DID. Resolve the handle to a DID yourself first.
 * await followAccount(context, { subject: { did: "alice.bsky.social" } });
 * ```
 *
 * @example A DID is an object, not a bare string
 * ```ts
 * import { followAccount } from "@hypercerts-org/sdk/social";
 *
 * // InvalidInputError: `subject` is `{ did }`, not the DID itself.
 * await followAccount(context, { subject: "did:plc:abc123" });
 * ```
 */
export const followAccount = createAction(followAccountAction);

/**
 * Stops following an account: deletes the `app.certified.graph.follow` record `follow.uri` points at, from
 * the authenticated account's repo.
 *
 * @remarks
 * Deletes exactly the record whose URI you give. The SDK does not scan the repository, ask an
 * indexer or read the followed account, so it does not look for other follow records of the same
 * account: after a duplicate follow (see {@link followAccount}), the other record stays until you
 * delete it with its own URI.
 *
 * Where the URI comes from: the `uri` that {@link followAccount} returned (keep it), or the
 * Hypercerts API, for example `app.certified.graph.getFollow`, which returns the follow record's
 * `uri` and `cid`. It is the URI of the follow record, not the DID of the followed account.
 *
 * The PDS treats deleting a record that does not exist as nothing to do and answers success, so a
 * stale URI is harmless and the call is safe to repeat. The call does not say whether it removed
 * anything.
 *
 * `cid` is optional. With it, the PDS deletes the record only if it still has that CID; without
 * it, the record is deleted whatever its version.
 *
 * The session needs permission to delete `app.certified.graph.follow` records.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; only that account's own records can be deleted.
 * @param input - The follow record, `{ uri, cid? }`, as the create function returned it. See {@link UnfollowAccountInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Nothing. It resolves when the PDS confirmed the deletion or that the record is absent.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a `follow.uri` that is not a
 * full record URI, one whose collection is not `app.certified.graph.follow` or that is in another
 * account's repository, or a `cid` that is not a CID string. Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link Error} If the client is not authenticated. Nothing was sent.
 * @throws {@link WriteRejectedError} If the PDS refused the deletion (HTTP 4xx). With `code`
 * `"InvalidSwap"` the record no longer has the given `cid`, or the repository is no longer at the
 * `swapCommit` you passed, so it was not deleted.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from the PDS. Calling again
 * is safe.
 *
 * @example
 * ```ts
 * import { followAccount, unfollowAccount } from "@hypercerts-org/sdk/social";
 *
 * // `context` comes from createSDKContext.
 * const follow = await followAccount(context, { subject: { did: "did:plc:abc123" } });
 * // Keep `follow` (its `uri` and `cid`) to undo it later.
 * await unfollowAccount(context, { follow });
 * ```
 *
 * @example The follow record's URI, not the followed account
 * ```ts
 * import { unfollowAccount } from "@hypercerts-org/sdk/social";
 *
 * // InvalidInputError: `follow.uri` is the URI of the follow record, not the DID of the followed account.
 * await unfollowAccount(context, { follow: { uri: "did:plc:abc123" } });
 * ```
 */
export const unfollowAccount = deleterOf<UnfollowAccountInput>(
  "unfollowAccount",
  follow.main.$type,
  "follow",
  { collectionHint: undoCollectionHint(follow.main.$type) },
);

/**
 * Follows a record's identity: creates an `app.certified.graph.entityFollow` record in the
 * authenticated account's repo.
 *
 * @remarks
 * The follow stores the subject's URI as a `app.certified.defs#recordSubject` and no CID, so it
 * keeps pointing at the record through later updates. With no CID to pin, the subject is a plain URI
 * stored as given and never read: ATProto lets a URI dangle, so the SDK does not check that the
 * record exists, and a follow of a record that is missing, private or of an unknown Lexicon is
 * created all the same. (A like or a repost differs: see {@link like}, which stores a CID and so
 * pins the version it read.) The record key is a new TID chosen by the SDK, or `options.rkey` when
 * supplied (the lexicon key rule is `tid`, so a supplied key must be a valid TID; an invalid key
 * throws `InvalidInputError` before any request, and a taken key throws `RecordAlreadyExistsError`
 * without overwriting the existing record), and `createdAt` defaults to the time of the call.
 *
 * Nothing is deduplicated: calling this again for the same record creates a second follow.
 * {@link unfollowEntity} deletes only the record whose URI it is given, so each duplicate has to be
 * undone with its own URI.
 *
 * `via` is optional: `{ uri }` of a record through which the subject was found. The SDK reads it to
 * pin its current version. See {@link ActionOptions}.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The record to follow and optional `createdAt` and `via`. See
 * {@link RecordActionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the follow's record key; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a `subject.uri` that is not a
 * full record URI (a bare DID, a handle authority or a partial URI), a `via.uri` that is not a
 * record URI, an invalid `rkey`, or a `createdAt` the lexicon rejects. Nothing was written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link RecordResolutionError} If the `via` record cannot be read. `reason` says whether
 * retrying can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated. Nothing was written.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not
 * safe to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling
 * again is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { followEntity } from "@hypercerts-org/sdk/social";
 *
 * // `context` comes from createSDKContext.
 * const follow = await followEntity(context, {
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 * });
 * ```
 *
 * @example An account is not a record
 * ```ts
 * import { followAccount, followEntity } from "@hypercerts-org/sdk/social";
 *
 * await followEntity(context, { subject: { uri: "did:plc:abc123" } }); // InvalidInputError
 * await followAccount(context, { subject: { did: "did:plc:abc123" } }); // follow an account like this
 * ```
 */
export const followEntity = createAction(followEntityAction);

/**
 * Stops following a record: deletes the `app.certified.graph.entityFollow` record `follow.uri` points at
 * from the authenticated account's repo.
 *
 * @remarks
 * Deletes exactly the record whose URI you give. The SDK does not scan the repository, ask an
 * indexer or read the followed record, so it does not look for other follow records of the same
 * subject: after a duplicate follow (see {@link followEntity}), the other record stays until you
 * delete it with its own URI. The followed record does not have to exist any more.
 *
 * Where the URI comes from: the `uri` that {@link followEntity} returned (keep it), or the
 * Hypercerts API, for example `app.certified.graph.getEntityFollow`, which returns the follow
 * record's `uri` and `cid`. It is the URI of the follow record, not the URI of the record that is
 * followed.
 *
 * The PDS treats deleting a record that does not exist as nothing to do and answers success, so a
 * stale URI is harmless and the call is safe to repeat. The call does not say whether it removed
 * anything.
 *
 * `cid` is optional. With it, the PDS deletes the record only if it still has that CID; without
 * it, the record is deleted whatever its version.
 *
 * The session needs permission to delete `app.certified.graph.entityFollow` records.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; only that account's own records can be deleted.
 * @param input - The follow record, `{ uri, cid? }`, as the create function returned it. See {@link UnfollowEntityInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Nothing. It resolves when the PDS confirmed the deletion or that the record is absent.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a `follow.uri` that is not a
 * full record URI, one whose collection is not `app.certified.graph.entityFollow` or that is in
 * another account's repository, or a `cid` that is not a CID string. Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link Error} If the client is not authenticated. Nothing was sent.
 * @throws {@link WriteRejectedError} If the PDS refused the deletion (HTTP 4xx). With `code`
 * `"InvalidSwap"` the record no longer has the given `cid`, or the repository is no longer at the
 * `swapCommit` you passed, so it was not deleted.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from the PDS. Calling again
 * is safe.
 *
 * @example
 * ```ts
 * import { followEntity, unfollowEntity } from "@hypercerts-org/sdk/social";
 *
 * // `context` comes from createSDKContext.
 * const follow = await followEntity(context, {
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 * });
 * // Keep `follow` (its `uri` and `cid`) to undo it later.
 * await unfollowEntity(context, { follow });
 * ```
 *
 * @example The follow record's URI, not the followed record's
 * ```ts
 * import { unfollowEntity } from "@hypercerts-org/sdk/social";
 *
 * // InvalidInputError: this is the followed activity, not an app.certified.graph.entityFollow record.
 * await unfollowEntity(context, {
 *   follow: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 * });
 * ```
 */
export const unfollowEntity = deleterOf<UnfollowEntityInput>(
  "unfollowEntity",
  entityFollow.main.$type,
  "follow",
  { collectionHint: undoCollectionHint(entityFollow.main.$type) },
);
