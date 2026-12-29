import {
  type CidString,
  type Client,
  type DidString,
  l,
  type NsidString,
  type RecordKeyString,
  type TypedBlobRef,
  type TypedLexMap,
} from "@atproto/lex";
import type { BlobData } from "../blob/upload-blob.js";
import type { SDKContext } from "../context.js";
import {
  RecordAlreadyExistsError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../errors.js";
import { describeError, isRecordNotFound, property } from "./describe.js";
import type { PreparedRecord } from "./prepare-record.js";
import { resolutionFailure } from "./resolution.js";
import { parseRecordUri, type StrongRef } from "./resolve-record-ref.js";
import { uploadVia } from "./upload-via.js";

/** A context with a client: the only kind that can write to an account's own repository. */
export type SessionContext = SDKContext & { readonly client: Client };

/** Narrows `context` to one that has a client. */
export function hasClient(context: SDKContext): context is SessionContext {
  return context.client !== undefined;
}

/** An existing record to replace with a new full value. */
export interface PlannedUpdate {
  /** The new full value, prepared with the record key the record already has. */
  readonly record: PreparedRecord;
  /**
   * The CID the record had when the caller read it and built `record` from it. Replace only if the
   * record still has it. A request that is one update is sent as `putRecord` with it, on both
   * targets. `applyWrites` cannot check one record alone, so in a plan with more writes it is not
   * sent: such an update is guarded against a concurrent change to that record only by a
   * `WritePlan.swapCommit` (on the PDS the operation reads one, on CGS only the caller's).
   */
  readonly swapRecord?: CidString | undefined;
  /** What the record is called in the message when `swapRecord` no longer matches, for example "Collection". Default: "record". */
  readonly noun?: string | undefined;
}

/** The commit a write request is conditional on, and whose choice it was. */
export interface CommitGuard {
  /**
   * The CID of the repo's head commit, which the request must still find as the repo's latest
   * commit. It is repo-wide: any other write to the repo since then makes it stale and the request
   * fails with `InvalidSwap`. Either the operation read it (see {@link WriteTarget.readHead}) or
   * the caller passed it as `WriteOptions.swapCommit`. Every target forwards it when set, on every
   * request it sends; whether operations set one by default is {@link WriteTarget.guardsWithHead}.
   */
  readonly swapCommit?: CidString | undefined;
  /**
   * Whether `swapCommit` is the caller's. It only changes the wording of the error for a stale
   * commit: calling again cannot help until the caller passes a new commit, whereas the SDK reads
   * its own afresh on every call.
   */
  readonly swapCommitFromCaller?: boolean | undefined;
}

/** What one call writes to a repo, in the order it must be written. */
export interface WritePlan extends CommitGuard {
  /** Deletes follow updates. The commit guard protects the versions read before submission. */
  readonly deletes?: readonly PlannedDelete[] | undefined;
  /** New records, in dependency order: records that others reference come first. */
  readonly creates: readonly PreparedRecord[];
  /** Existing records to replace with a new full value, written after the creates. */
  readonly updates: readonly PlannedUpdate[];
  /** Every create must fail if its record key is already taken. */
  readonly createOnly: boolean;
  /**
   * Whether calling again after an unknown outcome cannot duplicate records. A target must use it
   * (with `retrySafeReason`) to word the advice in its outcome-unknown error; it changes nothing
   * else. See `SubmitOptions.retrySafe` in submit-writes.ts.
   */
  readonly retrySafe?: boolean | undefined;
  /**
   * Why calling again is safe, when it is not "every record has a fixed key". Used by a target
   * in its outcome-unknown message, with `retrySafe`.
   */
  readonly retrySafeReason?: string | undefined;
  /**
   * The top-level record created at a caller-supplied `rkey`, when the call creates more than one
   * record and writes them in a batch. After an unknown outcome, the PDS target reads this key
   * back: the PDS answers a taken key on `applyWrites` with HTTP 500, so a record with another CID
   * there is reported as `RecordAlreadyExistsError` instead of leaving the outcome unknown.
   */
  readonly suppliedKey?: PreparedRecord | undefined;
}

export interface PlannedDelete {
  readonly collection: NsidString;
  readonly rkey: RecordKeyString;
  readonly ref: StrongRef;
}

/** The record `WriteTarget.delete` removes, and the version it must still have, if known. */
export interface DeleteTarget extends CommitGuard {
  /** The record's URI, `at://<did>/<collection>/<rkey>`. */
  readonly uri: string;
  /** Delete only if the record still has this CID. Absent: delete whatever version it has. */
  readonly cid?: CidString | undefined;
}

/**
 * Where one call writes: a repo, and the way to reach it. Every write, read-for-write and blob
 * upload of a call goes through it, so a call can target a repo other than the client's own.
 */
export interface WriteTarget {
  /** The repo written to. Becomes `build.did`, so URIs and CIDs are computed for that repo. */
  readonly did: DidString;
  /**
   * Whether an operation that updates a record it read and also creates records reads the repo's head
   * first and puts it in the plan as `swapCommit` (see `readCommitGuard`). True for an account's own
   * repo, which only the account writes. False for a group's repo: any member's write moves the head,
   * so a head guard added by default would refuse calls for reasons unrelated to the call. The target
   * still forwards a `swapCommit` that a plan carries, and `WriteOptions.swapCommit` always reaches
   * the plan (it replaces the head read, so it is used on both kinds of target).
   */
  readonly guardsWithHead: boolean;
  /** The CID of the repo's head commit, read from the repo's own PDS. */
  readHead(): Promise<CidString>;
  /** The record at `collection`/`rkey` (URI and CID), or undefined when there is none. */
  recordExists(collection: NsidString, rkey: RecordKeyString): Promise<StrongRef | undefined>;
  /** Uploads a blob to the repo. `mimeType` undefined: derive it from `body`. */
  uploadBlob(body: BlobData, mimeType?: string): Promise<TypedBlobRef>;
  /**
   * Writes the plan as one commit: every write happens or none does. Throws
   * WriteRejectedError, WriteOutcomeUnknownError, WriteResultMismatchError or
   * RecordAlreadyExistsError.
   */
  submit(plan: WritePlan): Promise<void>;
  /** Deletes one record. Throws WriteRejectedError or WriteOutcomeUnknownError. */
  delete(target: DeleteTarget): Promise<void>;
}

// `com.atproto.sync.getLatestCommit` is not among the lexicons bundled with `Client`.
export const getLatestCommit = l.query(
  "com.atproto.sync.getLatestCommit",
  l.params({ did: l.string({ format: "did" }) }),
  l.jsonPayload({ cid: l.string({ format: "cid" }), rev: l.string() }),
  ["RepoNotFound", "RepoTakendown", "RepoSuspended", "RepoDeactivated"],
);

/**
 * The target for the signed-in account's own repo, written through the context's client with
 * `applyWrites` (one atomic commit), `putRecord` for create-only writes, and `deleteRecord`.
 * `operation` names the public function in error messages.
 *
 * Boundaries, for every write:
 * - Never retries and never splits a request; the caller decides what to do about a failure.
 *   `plan.retrySafe` only changes the advice in the error message.
 * - Does not pass `validate`, so the PDS applies its own default; records are validated by the
 *   builders against their lexicons before they get here.
 * - Classifies a failure as definite only when the PDS answered with an HTTP 4xx other than 408.
 *   Everything else, including a 2xx whose body the client could not read, is outcome-unknown.
 * - Compares the PDS's reported URIs and CIDs with the computed ones, because records already
 *   reference each other by CID (not possible for deletes: `deleteRecord` answers with a commit).
 *
 * `submit` with `createOnly: false` uses `applyWrites`, one atomic commit. `plan.swapCommit` is the
 * only guard against a concurrent change that `applyWrites` offers. It covers the whole repo, so
 * any other write to the account since the head was read, not only one to the updated record,
 * rejects the request: a false alarm the caller accepts. Throws WriteRejectedError,
 * WriteOutcomeUnknownError or WriteResultMismatchError.
 *
 * `submit` with one update, no creates and an `updates[0].swapRecord` uses `putRecord` with that
 * `swapRecord`, so only a change to that record itself, not any other write to the account,
 * rejects the request (WriteRejectedError, `code` `InvalidSwap`, "the <noun> changed since it was
 * read"). It never reads the head. A plan with more writes keeps `applyWrites` and `swapCommit`.
 * A `swapCommit` the caller passed is sent with the `swapRecord` too (`putRecord` takes both), and
 * `InvalidSwap` then names both possible causes.
 * Calling again after an unknown outcome is not safe in general: the caller built the new value
 * from what it read, and a first attempt that succeeded changed the record.
 *
 * `submit` with `createOnly: true` uses `putRecord` with `swapRecord: null`, the lexicon's own "only
 * if absent". `applyWrites` cannot tell the caller a key is taken: the reference PDS answers a
 * `create` at a taken key with a generic HTTP 500, indistinguishable from a server fault.
 * `putRecord` is checked together with the write, so concurrent calls cannot overwrite each other,
 * and answers a taken key with HTTP 400 `InvalidSwap`, which is reported as a
 * RecordAlreadyExistsError (the only reason this request can fail that way). Checked against the
 * reference PDS only. With a `swapCommit` the caller passed, `putRecord` also gets it, and
 * `InvalidSwap` has two causes: the key is read to tell them apart (taken: RecordAlreadyExistsError,
 * else the commit is stale: WriteRejectedError). Calling again after an unknown outcome is safe: the
 * key is the same and the write is only made if absent. The plan must hold exactly one create and no
 * updates, else TypeError.
 *
 * `delete` uses `deleteRecord`, with `swapRecord: target.cid` when given, and `swapCommit` when the
 * caller passed one. With a CID it never deletes a record that has another version: the PDS refuses
 * (WriteRejectedError with `code` `InvalidSwap`) and nothing is deleted. Without one, and without a
 * `swapCommit`, the delete is unconditional. The reference PDS treats an already-missing record as
 * nothing to do and answers success whatever `swapRecord` or `swapCommit` says (checked against
 * it and CGS), so calling again after any outcome is safe. `attempted` of the errors is
 * `[{ uri, cid }]` with a CID and empty without one. Throws TypeError when `target.uri` is not a
 * record URI.
 */
export function pdsTarget(context: SessionContext, did: DidString, operation: string): WriteTarget {
  return {
    did,
    guardsWithHead: true,
    readHead: () => readHead(context.client, did, operation),
    recordExists: (collection, rkey) => recordExists(context.client, did, collection, rkey),
    uploadBlob: (body, mimeType) =>
      uploadVia(
        async (data, encoding) => (await context.client.uploadBlob(data, { encoding })).body.blob,
        body,
        mimeType,
      ),
    submit: (plan) => {
      if (plan.createOnly) return submitCreateOnly(context, did, operation, plan);
      return isGuardedSingleUpdate(plan)
        ? submitGuardedUpdate(context, did, operation, plan)
        : submitApplyWrites(context, did, operation, plan);
    },
    delete: (target) => deleteRecord(context, did, operation, target),
  };
}

/**
 * Whether `plan` is one update to a record the caller read, and nothing else: the one plan
 * `putRecord` can carry with a check on that record alone. Both targets send it that way.
 */
export function isGuardedSingleUpdate(plan: WritePlan): boolean {
  return (
    plan.creates.length === 0 &&
    !plan.deletes?.length &&
    plan.updates.length === 1 &&
    plan.updates[0]?.swapRecord !== undefined
  );
}

/**
 * The head commit of `did`'s repo as `client` reports it. `client` must talk to the account's own
 * PDS: that is the client's own PDS for the signed-in account, and a client for the PDS in the DID
 * document for any other.
 */
export async function readHead(client: Client, did: DidString, operation: string) {
  try {
    // `service: null` and `labelers: null`: the head must come from the account's own PDS, not from
    // an AppView the client may proxy to by default (the typed record methods do the same).
    const { body } = await client.xrpc(getLatestCommit, {
      params: { did },
      service: null,
      labelers: null,
    });
    return body.cid;
  } catch (error) {
    throw resolutionFailure(
      `${operation}: cannot read the latest commit of ${did}'s repository, so the write cannot be made safe against concurrent changes (${describeError(error)}). Nothing was written.`,
      error,
      did,
    );
  }
}

/** The record at `collection`/`rkey` in `did`'s repo, read through `client` (see {@link readHead}). */
export async function recordExists(
  client: Client,
  did: DidString,
  collection: NsidString,
  rkey: RecordKeyString,
): Promise<StrongRef | undefined> {
  try {
    const { body } = await client.getRecord(collection, rkey, { repo: did });
    // The lexicon types `cid` as optional; a PDS always sends it, and callers only test for presence.
    return { uri: body.uri, cid: body.cid } as StrongRef;
  } catch (error) {
    if (isRecordNotFound(error)) return undefined;
    throw error;
  }
}

async function submitApplyWrites(
  context: SessionContext,
  did: DidString,
  operation: string,
  plan: WritePlan,
): Promise<void> {
  const { creates } = plan;
  const updates = plan.updates.map(({ record }) => record);
  const request: WriteRequest = {
    created: creates.map((record) => record.ref),
    updated: updates.map((record) => record.ref),
    deleted: plan.deletes?.map(({ ref }) => ref),
    ...commitOf(plan),
  };
  try {
    await submitRequest(
      operation,
      request,
      async () => {
        const response = await context.client.applyWrites(
          () => [
            ...creates.map(({ collection, rkey, value }) => ({
              $type: "com.atproto.repo.applyWrites#create" as const,
              collection,
              rkey,
              value,
            })),
            ...updates.map(({ collection, rkey, value }) => ({
              $type: "com.atproto.repo.applyWrites#update" as const,
              collection,
              rkey,
              value,
            })),
            ...(plan.deletes ?? []).map(({ collection, rkey }) => ({
              $type: "com.atproto.repo.applyWrites#delete" as const,
              collection,
              rkey,
            })),
          ],
          {
            repo: did,
            ...(plan.swapCommit === undefined ? {} : { swapCommit: plan.swapCommit }),
          },
        );
        return response.body.results;
      },
      plan.retrySafe ?? false,
      plan.retrySafeReason,
    );
  } catch (error) {
    if (error instanceof WriteOutcomeUnknownError && plan.suppliedKey !== undefined) {
      throw await classifySuppliedKeyCollision(context, did, operation, plan.suppliedKey, error);
    }
    throw error;
  }
}

// The PDS answers a taken key on `applyWrites` with HTTP 500, which is otherwise an unknown outcome.
// For a caller-supplied top-level key, read it back: a record there with another CID means the key
// was taken and the batch was most likely refused. The unknown outcome stays the cause so the message
// does not promise that nothing was written.
async function classifySuppliedKeyCollision(
  context: SessionContext,
  did: DidString,
  operation: string,
  record: PreparedRecord,
  unknown: WriteOutcomeUnknownError,
): Promise<Error> {
  let stored: StrongRef | undefined;
  try {
    stored = await recordExists(context.client, did, record.collection, record.rkey);
  } catch {
    return unknown;
  }
  if (stored === undefined || stored.cid === record.ref.cid) return unknown;
  return toAlreadyExists(operation, record.ref.uri, {
    attempted: unknown.attempted,
    status: 400,
    code: "InvalidSwap",
    cause: unknown,
  });
}

async function submitGuardedUpdate(
  context: SessionContext,
  did: DidString,
  operation: string,
  plan: WritePlan,
): Promise<void> {
  const [{ record, swapRecord, noun }] = plan.updates as [PlannedUpdate, ...PlannedUpdate[]];
  await submitRequest(
    operation,
    {
      created: [],
      updated: [record.ref],
      ...commitOf(plan),
      staleRecord: { uri: record.ref.uri, noun: noun ?? "record" },
    },
    async () => {
      const response = await context.client.putRecord(
        record.value as TypedLexMap<NsidString>,
        record.rkey,
        {
          repo: did,
          ...(swapRecord === undefined ? {} : { swapRecord }),
          ...(plan.swapCommit === undefined ? {} : { swapCommit: plan.swapCommit }),
        },
      );
      return [response.body];
    },
    plan.retrySafe ?? false,
    plan.retrySafeReason,
  );
}

async function submitCreateOnly(
  context: SessionContext,
  did: DidString,
  operation: string,
  plan: WritePlan,
): Promise<void> {
  const [record, ...rest] = plan.creates;
  if (record === undefined || rest.length > 0 || plan.updates.length > 0) {
    throw new TypeError(
      `${operation}: a create-only write holds exactly one create and no updates on the PDS (it uses putRecord), but got ${plan.creates.length} creates and ${plan.updates.length} updates. This is a bug in the SDK.`,
    );
  }
  try {
    await submitRequest(
      operation,
      {
        created: [record.ref],
        updated: [],
        ...commitOf(plan),
        staleRecord: undefined,
        fixedKey: true,
      },
      async () => {
        const response = await context.client.putRecord(
          record.value as TypedLexMap<NsidString>,
          record.rkey,
          {
            repo: did,
            // The lexicon allows `null` ("must not exist yet"); the client's option type leaves it out.
            swapRecord: null as unknown as string,
            ...(plan.swapCommit === undefined ? {} : { swapCommit: plan.swapCommit }),
          },
        );
        return [response.body];
      },
      plan.retrySafe ?? true,
      plan.retrySafeReason,
    );
  } catch (error) {
    if (!(error instanceof WriteRejectedError && error.code === "InvalidSwap")) throw error;
    // A taken key is the only reason `InvalidSwap` can have without a `swapCommit`; with one it may
    // be a stale commit too, which only the key can tell apart.
    const taken = plan.swapCommit === undefined || (await isKeyTaken(context, did, record));
    throw taken ? toAlreadyExists(operation, record.ref.uri, error) : error;
  }
}

// A failed read counts as not taken: the error to report is then the rejection the PDS gave.
async function isKeyTaken(
  context: SessionContext,
  did: DidString,
  { collection, rkey }: PreparedRecord,
): Promise<boolean> {
  try {
    return (await recordExists(context.client, did, collection, rkey)) !== undefined;
  } catch {
    return false;
  }
}

async function deleteRecord(
  context: SessionContext,
  did: DidString,
  operation: string,
  target: DeleteTarget,
): Promise<void> {
  const { atUri, collection, rkey } = parseRecordUri(target.uri, operation);
  try {
    await context.client.deleteRecord(collection, rkey, {
      repo: did,
      ...(target.cid === undefined ? {} : { swapRecord: target.cid }),
      ...(target.swapCommit === undefined ? {} : { swapCommit: target.swapCommit }),
    });
  } catch (error) {
    throw classifyDeleteFailure(operation, error, atUri, target);
  }
}

/** What one request tried to write, for messages and for the errors' `attempted`. */
export interface WriteRequest extends CommitGuard {
  readonly created: readonly StrongRef[];
  readonly updated: readonly StrongRef[];
  readonly deleted?: readonly StrongRef[] | undefined;
  /**
   * Set when the request is conditional on one record's CID (`putRecord` with `swapRecord`).
   * `callerMayBeRefused` is set by the CGS target: there `InvalidSwap` is also the answer to a member
   * who may not replace the record, so a retry may never succeed and the message must not promise it.
   */
  readonly staleRecord?:
    | { readonly uri: string; readonly noun: string; readonly callerMayBeRefused?: boolean }
    | undefined;
  /** Set for a create-only write with a fixed key (`self`), so unsafe-retry advice does not mention duplicate keys. */
  readonly fixedKey?: boolean | undefined;
  /** Who answers the request, as it reads in a message. Defaults to {@link PDS_SERVICE}. */
  readonly service?: string | undefined;
}

/** How errors name the account's PDS; the CGS target names the Certified Group Service instead. */
export const PDS_SERVICE = "the PDS";

const serviceOf = (request: WriteRequest) => request.service ?? PDS_SERVICE;

/** The commit guard of a plan, as the request it becomes carries it. */
export function commitOf({ swapCommit, swapCommitFromCaller }: CommitGuard): CommitGuard {
  return { swapCommit, swapCommitFromCaller };
}

export function toAlreadyExists(
  operation: string,
  uri: string,
  rejected: Pick<WriteRejectedError, "attempted" | "status" | "code" | "cause">,
): RecordAlreadyExistsError {
  // A `cause` that is an unknown outcome means the key was found by reading back after a lost
  // answer. That the key is taken is then only the likely reason the request failed: it may have
  // landed and the record changed afterwards, so the message cannot say nothing was written.
  const message =
    rejected.cause instanceof WriteOutcomeUnknownError
      ? `${operation}: a record already exists at ${uri} with another CID than the one this call computed, but the request got no usable answer, so it is not known whether it was refused. Most likely it was, because the key is taken: then nothing was written and the existing record is unchanged. If it was applied and the record changed afterwards, the records in \`attempted\` were written: check them (for example with com.atproto.repo.getRecord) before calling again. ${operation} never overwrites the record at ${uri}.`
      : `${operation}: a record already exists at ${uri}, so nothing was written and the existing record is unchanged. ${operation} never overwrites the record at ${uri}.`;
  return new RecordAlreadyExistsError(
    message,
    uri,
    rejected.attempted,
    { status: rejected.status, code: rejected.code },
    { cause: rejected.cause },
  );
}

export function classifyDeleteFailure(
  operation: string,
  error: unknown,
  uri: StrongRef["uri"],
  { cid, swapCommit }: Pick<DeleteTarget, "cid" | "swapCommit">,
  service: string = PDS_SERVICE,
) {
  const reason = describeError(error);
  const attempted = cid === undefined ? [] : [{ uri, cid }];
  const rejection = definiteRejection(error);
  if (rejection === undefined) {
    // Without a CID, a repeat of a delete at the fixed key `self` (`deleteProfile`,
    // `deleteOrganization`) would also delete a record another writer created there since.
    const repeatAdvice =
      cid === undefined && uri.endsWith("/self")
        ? `The SDK does not retry. Do not call ${operation} again without a cid: if the first attempt did delete it and another writer has since created a new record at ${uri}, a repeat deletes that one too. Read it with com.atproto.repo.getRecord first, and pass its cid to delete only that version.`
        : `The SDK does not retry, but calling ${operation} again is safe: deleting a record that is already gone succeeds. To check first, use com.atproto.repo.getRecord.`;
    return new WriteOutcomeUnknownError(
      `${operation}: no usable answer from ${service} (${reason}), so it is not known whether ${uri} was deleted. ${repeatAdvice}`,
      attempted,
      { cause: error },
    );
  }
  return new WriteRejectedError(
    deleteRejection(operation, { uri, cid, swapCommit, service, ...rejection, reason }),
    attempted,
    rejection,
    { cause: error },
  );
}

function deleteRejection(
  operation: string,
  { uri, cid, swapCommit, service, status, code, reason }: DeleteRejection,
): string {
  if (code === "InvalidSwap" && swapCommit !== undefined) {
    const record =
      cid === undefined ? "" : `, or ${uri} no longer has the version (CID ${cid}) that was given`;
    return `${operation}: the repository is no longer at the commit passed as \`swapCommit\`${record} (HTTP ${status}: ${reason}), so ${service} refused to delete ${uri}. It was not deleted. The SDK neither retries nor deletes without those checks. Get the repository's current commit (com.atproto.sync.getLatestCommit) and call ${operation} again with it, or without \`swapCommit\` to skip the commit check.${cid === undefined ? "" : " If the record changed, calling again with the same `cid` fails again: read the record for its current CID, or call without `cid`."}`;
  }
  if (code === "InvalidSwap" && cid !== undefined) {
    return `${operation}: ${uri} no longer has the version (CID ${cid}) that was given, so ${service} refused to delete it (HTTP ${status}: ${reason}). It was not deleted: something changed or replaced it in between. The SDK neither retries nor deletes without that check. Read the record for its current CID, or call ${operation} without \`cid\` to delete it whatever its version.`;
  }
  return `${operation}: ${service} rejected the request (HTTP ${status}: ${reason}), so ${uri} was not deleted. Fix the cause (for example the session's permissions or a rate limit) and call again.`;
}

interface DeleteRejection extends Pick<DeleteTarget, "cid" | "swapCommit"> {
  readonly uri: string;
  readonly service: string;
  readonly status: number;
  readonly code: string | undefined;
  readonly reason: string;
}

// The one rule for telling a refused request from an unknown outcome: the PDS answered with an
// HTTP 4xx other than 408 (so nothing was applied). Returns its status and XRPC error code, or
// undefined for everything else, including a 2xx whose body the client could not read.
export function definiteRejection(
  error: unknown,
): { status: number; code: string | undefined } | undefined {
  const status = property(error, "status");
  // Positive range check, so a NaN status stays an unknown outcome.
  if (!(typeof status === "number" && status >= 400 && status < 500 && status !== 408)) {
    return undefined;
  }
  const code = property(error, "error");
  return { status, code: typeof code === "string" ? code : undefined };
}

// Sends one write request and checks what it reports. `send` resolves to the PDS's results, one
// per record in request order, or `undefined` if the PDS reported none. `retrySafe` says whether
// calling again after an unknown outcome cannot duplicate records; it only changes the advice in
// the error message.
export async function submitRequest(
  operation: string,
  request: WriteRequest,
  send: () => Promise<readonly unknown[] | undefined>,
  retrySafe: boolean,
  retrySafeReason?: string,
): Promise<void> {
  let results: readonly unknown[] | undefined;
  try {
    results = await send();
  } catch (error) {
    throw classifyFailure(operation, error, request, retrySafe, retrySafeReason);
  }
  assertReportedRefs(operation, request, results);
}

const attemptedOf = ({ created, updated, deleted = [] }: WriteRequest) => [
  ...created,
  ...updated,
  ...deleted,
];

const recordsOf = (refs: readonly StrongRef[]) =>
  refs.length === 1 ? "the record" : `the ${refs.length} records`;

// What a request did or did not do to each record, worded for `effect`. A request that only creates
// keeps the plain wording, so a caller never reads "created" about an update.
function describeEffects(
  { created, updated, deleted }: WriteRequest,
  effect: { created: string; changed: string; deleted: string },
): string {
  if (deleted?.length) {
    const deletion = `${recordsOf(deleted)} ${deleted.length === 1 ? "was" : "were"} ${effect.deleted}`;
    return created.length + updated.length === 0
      ? deletion
      : `${describeEffects({ created, updated }, effect)} and ${deletion}`;
  }
  if (updated.length === 0) {
    return `${recordsOf(created)} ${created.length === 1 ? "was" : "were"} ${effect.created}`;
  }
  return [
    ...(created.length === 0 ? [] : [`${newRecordsOf(created)} ${effect.created}`]),
    `${updated.map((ref) => ref.uri).join(", ")} was ${effect.changed}`,
  ].join(" and ");
}

const newRecordsOf = (refs: readonly StrongRef[]) =>
  refs.length === 1 ? "the new record was" : `the ${refs.length} new records were`;

// The wording when the PDS refused the request, and when no usable answer came back.
const NOT_WRITTEN = { created: "not created", changed: "not changed", deleted: "not deleted" };
const MAYBE_WRITTEN = { created: "created", changed: "changed", deleted: "deleted" };

function classifyFailure(
  operation: string,
  error: unknown,
  request: WriteRequest,
  retrySafe: boolean,
  retrySafeReason?: string,
) {
  const reason = describeError(error);
  const attempted = attemptedOf(request);
  const details = definiteRejection(error);
  if (details !== undefined) {
    const { status, code } = details;
    const message = rejectionMessage(operation, reason, status, code, request);
    return new WriteRejectedError(message, attempted, details, { cause: error });
  }
  return new WriteOutcomeUnknownError(
    `${operation}: no usable answer from ${serviceOf(request)} (${reason}), so it is not known whether ${describeEffects(request, MAYBE_WRITTEN)}: ${attempted.map((ref) => ref.uri).join(", ")}. ` +
      retryAdvice(operation, request, retrySafe, retrySafeReason),
    attempted,
    { cause: error },
  );
}

function rejectionMessage(
  operation: string,
  reason: string,
  status: number,
  code: string | undefined,
  request: WriteRequest,
): string {
  if (code === "InvalidSwap" && request.swapCommitFromCaller === true) {
    return callerCommitStale(operation, reason, status, request);
  }
  if (code === "InvalidSwap" && request.staleRecord !== undefined) {
    return recordChanged(operation, reason, request.staleRecord, serviceOf(request));
  }
  if (code === "InvalidSwap" && request.swapCommit !== undefined) {
    return repositoryChanged(operation, reason, request);
  }
  return (
    `${operation}: ${serviceOf(request)} rejected the request (HTTP ${status}: ${reason}), so ${describeEffects(request, NOT_WRITTEN)}. ` +
    "Nothing needs cleaning up. Fix the cause (for example the input, the session's permissions or a rate limit) and call again."
  );
}

function retryAdvice(
  operation: string,
  request: WriteRequest,
  retrySafe: boolean,
  retrySafeReason?: string,
): string {
  if (request.deleted?.length) {
    return "The SDK does not retry. Check each attempted URI and its current version before trying again.";
  }
  if (retrySafe) {
    const subject =
      retrySafeReason ??
      (attemptedOf(request).length !== 1
        ? "every record has a fixed key and none is created if it exists, so the call either creates them or fails because one already exists"
        : "the record has a fixed key and is only created if absent, so the call either creates it or fails because it already exists");
    return `The SDK does not retry, but calling ${operation} again is safe: ${subject}, most likely from the first attempt. To check first, use com.atproto.repo.getRecord.`;
  }
  if (request.created.length === 0) {
    return `Read ${request.updated.length === 1 ? "the updated record" : "the updated records"} (for example with com.atproto.repo.getRecord) to see whether the change was applied before trying again. The SDK does not retry, because calling ${operation} again would apply the change a second time if the first attempt succeeded.`;
  }
  if (request.fixedKey && request.updated.length === 0) {
    return `Check whether it exists (for example with com.atproto.repo.getRecord) before trying again. The SDK does not retry: if the first attempt created it, calling ${operation} again would read that record and apply the change to it a second time.`;
  }
  const check =
    request.updated.length === 0
      ? "Check whether they exist"
      : "Check which of the new records exist and whether the updated record changed";
  return `${check} (for example with com.atproto.repo.getRecord) before trying again. The SDK does not retry, because calling ${operation} again would create duplicates with new record keys if the first attempt succeeded.`;
}

// `InvalidSwap` on `putRecord` with `swapRecord`: the record no longer has the CID the caller read.
// Through CGS it is also what a member gets for a record that has no author row (written before the
// group was set up, or outside CGS): CGS then treats the update as a create and sends `swapRecord: null`.
// The two causes cannot be told apart, so that message does not promise that calling again works.
function recordChanged(
  operation: string,
  reason: string,
  { uri, noun, callerMayBeRefused }: NonNullable<WriteRequest["staleRecord"]>,
  service: string,
): string {
  if (callerMayBeRefused === true) {
    return (
      `${operation}: ${service} refused to replace ${uri} (HTTP 400: ${reason}), either because the ${noun} changed since it was read or because the caller may not replace it (a member updating a record they did not write through CGS gets this answer). ` +
      `Nothing was written: ${uri} was not changed. The SDK neither retries nor merges. Nothing needs cleaning up. Read the ${noun} again and call once more; if it is refused again, ask a group admin to make the change.`
    );
  }
  return (
    `${operation}: the ${noun} changed since it was read (HTTP 400: ${reason}), so ${service} refused to replace ${uri}. ` +
    `Nothing was written: ${uri} was not changed. Other writes to the account do not cause this. The SDK neither retries nor merges. Nothing needs cleaning up. Call again to read the ${noun} afresh and try once more.`
  );
}

// `InvalidSwap` on a request that carries the `swapCommit` the caller passed (and, for `putRecord`,
// a `swapRecord` too, which can be the cause as well). Calling again cannot help until the caller
// passes a newer commit, so the message says so, unlike `repositoryChanged`.
function callerCommitStale(
  operation: string,
  reason: string,
  status: number,
  request: WriteRequest,
): string {
  const { staleRecord } = request;
  const refused = staleRecord?.callerMayBeRefused === true;
  const orRefused = refused
    ? ", or the caller may not replace it (a member updating a record they did not write through CGS gets this answer)"
    : "";
  const record =
    staleRecord === undefined
      ? ""
      : `, or ${staleRecord.uri} no longer has the version that was read${orRefused}`;
  return (
    `${operation}: the repository is no longer at the commit passed as \`swapCommit\`${record} (HTTP ${status}: ${reason}), so ${serviceOf(request)} refused the write. ` +
    `Nothing was written: ${describeEffects(request, NOT_WRITTEN)}. Any other write to the repository since then makes the commit stale (in an organization's repository, any member's). ` +
    `The SDK neither retries nor merges. Nothing needs cleaning up. Get the repository's current commit (com.atproto.sync.getLatestCommit), read again what the write is based on, and call again with it.${refused ? " If it is refused again, ask a group admin to make the change." : ""}`
  );
}

// `InvalidSwap` is what the PDS answers when the repo head is no longer the one the caller read:
// the one rejection that is not a mistake in the input and that calling again is expected to fix.
function repositoryChanged(operation: string, reason: string, request: WriteRequest): string {
  return (
    `${operation}: the repository changed since it was read (HTTP 400: ${reason}), most likely because another write to this account landed in between. ` +
    `Nothing was written: ${describeEffects(request, NOT_WRITTEN)}. The SDK neither retries nor merges. Nothing needs cleaning up. Call again to read the repository afresh and try once more.`
  );
}

// `results` is optional in the response schema. A PDS that omits it is trusted; one that returns
// it must agree with the computed references.
function assertReportedRefs(
  operation: string,
  request: WriteRequest,
  results: readonly unknown[] | undefined,
): void {
  if (results === undefined) return;
  const attempted = attemptedOf(request);
  const reported = results.map(toRef);
  const matches =
    reported.length === attempted.length &&
    reported.every((ref, i) => {
      if (i < request.created.length + request.updated.length) {
        return ref?.uri === attempted[i]?.uri && ref?.cid === attempted[i]?.cid;
      }
      const nsid = request.service === undefined ? "com.atproto.repo" : "app.certified.group.repo";
      return property(results[i], "$type") === `${nsid}.applyWrites#deleteResult`;
    });
  if (!matches && request.deleted?.length) {
    throw new WriteResultMismatchError(
      `${operation}: ${serviceOf(request)} returned unexpected batch results. Check the attempted records before retrying.`,
      attempted,
      reported.filter((ref) => ref !== undefined),
    );
  }
  if (matches) return;
  const [applied, references] =
    request.updated.length === 0
      ? ["created the records", "the new records"]
      : ["applied the writes", "the records"];
  throw new WriteResultMismatchError(
    `${operation}: ${serviceOf(request)} ${applied} but reported different URIs or CIDs than the SDK computed, so references between ${references} may not match what is stored. ` +
      `Computed: ${JSON.stringify(attempted)}. Reported: ${JSON.stringify(reported)}.`,
    attempted,
    reported.filter((ref) => ref !== undefined),
  );
}

function toRef(result: unknown): StrongRef | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const { uri, cid } = result as { uri?: unknown; cid?: unknown };
  return typeof uri === "string" && typeof cid === "string"
    ? ({ uri, cid } as StrongRef)
    : undefined;
}
