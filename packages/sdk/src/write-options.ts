import type { CidString, DidString, RecordKeyString } from "@atproto/lex";

/**
 * The optional last argument of every operation that writes: which repository to write to, and
 * optionally the commit it must still be at.
 *
 * @remarks
 * Leave `repo` out, or pass the signed-in account's own DID, and the operation writes to the
 * account's own repository through the context's client, exactly as without this argument.
 *
 * Pass the DID of an organization's repository to write to it through the Certified Group Service
 * (CGS) instead. The context must then have been created with `cgs` (see
 * {@link createSDKContext}), and the signed-in account must be a member of the group with the role
 * the operation needs; CGS enforces that, and the SDK does not check it. `createProfile`,
 * `updateProfile`, `deleteProfile`, `createOrganization`, `updateOrganization` and
 * `deleteOrganization` write `app.certified.actor.profile` and `app.certified.actor.organization`,
 * which need the `admin` role whatever the record key and whoever wrote the record; a member gets
 * HTTP 403 ({@link WriteRejectedError}), a delete of a record that is already gone included. CGS
 * also restricts `app.bsky.actor.profile` to admins, which no SDK operation writes.
 *
 * Creates and updates go to CGS in one atomic request per call: every record of the call is
 * written or none is. CGS checks the role of every write first, so one refused write (for example
 * a member's profile write) refuses the whole call with HTTP 403 and nothing is written. A call
 * that only updates one record is a `putRecord` with `swapRecord`, so it fails with `InvalidSwap`
 * if that record changed after the SDK read it, as on your own repository. It also fails that way
 * for a member updating a record CGS has no author row for (written before the group was
 * registered or imported, or outside CGS); calling again does not help there, an admin can make
 * the change. A call that writes several records is one `applyWrites`, which has no per-record
 * check: an update in it does not fail when the record changed after the SDK read it (the change
 * is overwritten, even with a pinned `cid`), and the repository-wide `swapCommit` is not sent
 * unless you pass `swapCommit` yourself (below), because any member's write to the group would
 * fail it. Deletes (`delete*`, `unlike`, `unrepost`, `unfollow*`) are single `deleteRecord`
 * requests and keep their `cid` check.
 * With OAuth, the session needs an `rpc:` scope for each method the call uses (`applyWrites`,
 * `putRecord`, `deleteRecord`, `uploadBlob`): see {@link CreateSDKContextOptions.cgs}.
 *
 * `deleteRecords` uses one guarded `applyWrites` even through CGS. Single-record delete
 * operations keep their usual `deleteRecord` request.
 *
 * `swapCommit` makes the write conditional on the repository's latest commit. Through CGS it is the
 * only way to guard a call that writes several records against a concurrent change; on your own
 * repository it replaces the commit the SDK reads itself.
 *
 * @example
 * ```ts
 * import { createProject } from "@hypercerts-org/sdk/project";
 *
 * // `context` was created with `cgs`; `orgDid` is the organization's DID.
 * await createProject(context, input, { repo: orgDid });
 * ```
 *
 * @example Writing only if the repository has not changed since you read it
 * ```ts
 * import { updateCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` was created with `cgs`; `input` and `orgDid` come from your app; `pdsUrl` is the PDS
 * // that hosts the organization's repository.
 * const url = `${pdsUrl}/xrpc/com.atproto.sync.getLatestCommit?did=${orgDid}`;
 * const response = await fetch(url);
 * const { cid: swapCommit } = await response.json();
 * // An error body has no `cid`, and `swapCommit: undefined` would send the write unguarded.
 * if (!response.ok || typeof swapCommit !== "string") {
 *   throw new Error(`getLatestCommit failed (HTTP ${response.status})`);
 * }
 * // ...read the records you base the change on, then write:
 * await updateCollection(context, input, { repo: orgDid, swapCommit });
 * // Throws WriteRejectedError (code "InvalidSwap") if anyone wrote to the repository in between.
 * ```
 */
export interface WriteOptions {
  /**
   * The DID of the repository to write to. Default: the signed-in account's own repository.
   *
   * @remarks
   * Not a handle: a handle can change hands, and the SDK stores URIs and CIDs that must keep
   * pointing at this repository.
   */
  readonly repo?: DidString | undefined;

  /**
   * Write only if the repository's latest commit is still this one. Default: no check from you.
   *
   * @remarks
   * The CID of the repository's latest commit: the `cid` that `com.atproto.sync.getLatestCommit`
   * returns for the repository's DID, asked of the PDS that hosts it (the account's own PDS, or the
   * organization's). Read it before you read the records the write is based on, so that it covers
   * what you read.
   *
   * It is sent with the call's write request: `applyWrites`, `putRecord` or `deleteRecord`, to your
   * own PDS or to the Certified Group Service (CGS). If the repository has a newer commit by then,
   * the write is refused with {@link WriteRejectedError} (`code: "InvalidSwap"`) and nothing is
   * written. The SDK does not retry or merge: get the current commit, read again what you base the
   * write on, and call again.
   *
   * The check is repository-wide. Any other write to the repository since then makes it fail, a
   * post or a like included; in an organization's repository, any member's write. A call that
   * finds nothing to write (for example `addActivityToCollection` with `deduplicate` and an Activity
   * already in the Collection) sends no request and checks nothing. A delete of a record that is
   * already missing succeeds even when this commit is stale: the PDS treats it as nothing to do.
   *
   * Your commit takes the place of the SDK's own. On your own repository, an operation that
   * updates a record it read and also creates records reads the latest commit itself and sends it;
   * with `swapCommit` it reads none and sends yours. A single update that the SDK already guards
   * with the record's CID (`putRecord` with `swapRecord`) is sent with both checks, and
   * `InvalidSwap` then means either one failed.
   *
   * Every operation that takes `WriteOptions` accepts it: creates, updates and deletes. `uploadBlob`
   * does not, because an upload is not a commit. The SDK checks only that it is a CID; whether it
   * is the repository's commit is for the PDS to decide. Anything else throws `TypeError` before a
   * request is sent.
   */
  readonly swapCommit?: CidString | undefined;
}

/**
 * The optional last argument of every operation that creates records: the repository to write to,
 * optionally the commit it must still be at, and the record key (`rkey`) of the call's top-level
 * record.
 *
 * @remarks
 * `repo` and `swapCommit` work as in {@link WriteOptions}. `rkey` chooses the key of the record the
 * call is named after: the Activity in `createActivity`, the Project in `createProject`, the
 * Collection in `createCollection`, the award in `awardBadge`, the like in `like`. Supporting
 * records that the call creates for the top-level record (a new rights record, tag, location,
 * Activity or badge definition) keep their own keys; one `rkey` cannot name several records.
 *
 * Omit `rkey` and keys are chosen as before: a fixed key such as `self` stays, an input-decided key
 * such as a vocabulary tag's `<category>.<key>` stays, and every other new record gets a fresh TID.
 *
 * A supplied `rkey` is checked against the record's lexicon key rule before any request is sent
 * (before any record is read, uploaded or written):
 * - `any` (Activities, Features, vocabulary tags): any valid AT Protocol record key, 1 to 512
 *   characters from `a-z`, `A-Z`, `0-9`, `.`, `_`, `~`, `:`, `-`, and not `.` or `..`.
 * - `tid` (Projects, Collections, most other records): a valid canonical TID, 13 base32-sortable
 *   characters whose first character has its leading bit zero, for example `3k2a4b5c6d7ef`.
 * - `literal:...` (profiles and organizations at `self`): no override is possible; supplying `rkey`
 *   throws `TypeError`.
 * An invalid or fixed-key `rkey` throws `TypeError` naming the key rule and what a valid key looks
 * like, and sends no request.
 *
 * A taken key is never overwritten. If a record already exists at the supplied `rkey`, the call
 * throws {@link RecordAlreadyExistsError} and leaves it unchanged; for a call that creates only
 * the top-level record, the PDS checks the key as part of the write (`putRecord` with `swapRecord:
 * null`). One exception on the reference PDS: an identical keyed retry (same content, including
 * `createdAt`, so the same CID) is a harmless no-op that returns the existing URI and CID instead
 * of throwing. After an uncertain organization write through CGS, the read-back can find another
 * record at the key and throw `RecordAlreadyExistsError` even if this call wrote records first:
 * inspect `attempted` before reusing the key or retrying.
 *
 * On your own repository, a call that creates only the top-level record is written with
 * `putRecord`. The PDS requires both `create` and `update` OAuth permission on that collection for
 * `putRecord`, even though the call never overwrites: a session with only `create` is refused with
 * `WriteRejectedError` (403) once `rkey` is supplied. Calls that create supporting records in the
 * same batch use `applyWrites` and need only `create`.
 *
 * Calling a create operation again after {@link WriteOutcomeUnknownError} is usually unsafe because
 * a retry can duplicate supporting records under new TIDs. With a supplied `rkey`, calling again is
 * safe while the record at that `rkey` exists: an atomic create either creates everything or fails
 * with {@link RecordAlreadyExistsError} because the record at that `rkey` exists, most likely from
 * the first attempt. If that record was deleted after the first attempt, a retry creates new
 * supporting records next to those the first attempt wrote. Check the URI (for example with
 * `com.atproto.repo.getRecord`) and compare its CID and the entries of `attempted`, supporting
 * records included, before treating the records as created; mere existence at the key is not proof
 * that this call wrote it when another writer may have used the same `rkey`. To create a second,
 * distinct record, omit `rkey` or pass a fresh one.
 *
 * @example Choosing an Activity's key
 * ```ts
 * import { createActivity } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext.
 * const activity = await createActivity(context, input, { rkey: "maearth-12345" });
 * console.log(activity.uri); // at://<did>/org.hypercerts.claim.activity/maearth-12345
 * ```
 *
 * @example Choosing a Project's key requires a TID
 * ```ts
 * import { createProject } from "@hypercerts-org/sdk/project";
 *
 * const project = await createProject(context, input, { rkey: "3k2a4b5c6d7ef" });
 * // A non-TID key such as "maearth-12345" throws TypeError before any request.
 * ```
 *
 * @example A fixed-key record rejects `rkey`
 * ```ts
 * import { createProfile } from "@hypercerts-org/sdk/actor";
 *
 * // TypeError: app.certified.actor.profile has the fixed key "self".
 * await createProfile(context, { displayName: "Alice" }, { rkey: "alice" });
 * ```
 */
export interface CreateOptions extends WriteOptions {
  /**
   * The record key of the top-level record the call creates. Omitted: the SDK chooses the key as
   * before (a fixed key, an input-decided key, or a fresh TID).
   *
   * @remarks
   * Checked against the record's lexicon key rule before any request is sent. Fixed-key records
   * reject it with `TypeError`; a valid key that is already taken throws
   * {@link RecordAlreadyExistsError} without overwriting the existing record. Supporting records
   * created by the same call keep their own keys. See {@link CreateOptions}.
   */
  readonly rkey?: RecordKeyString | undefined;
}
