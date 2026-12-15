import type { CidString, DidString } from "@atproto/lex";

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
