// The WriteTarget for an organization's repo, written through the Certified Group Service (CGS).
//
// A plan is one `app.certified.group.repo.applyWrites` request: the creates, then the updates, which
// CGS commits atomically to the group's repo (all of it or none of it). The exception is one update
// to a record the caller read, with no creates: it is `putRecord` with `swapRecord`, as on the PDS.
// Batch deletes use guarded applyWrites. Single deletes and uploads have their own requests.
//
// Rules for every request:
// - Authentication comes from `cgs-auth.ts`, chosen once per target: a fresh service-auth token per
//   request from the signed-in account's PDS, or the group's API key. `repo` is on the querystring of
//   every request (`post` refuses to compile a call without it), which an API-key request needs to
//   find its group.
// - Creates are always sent with `rkey`, so the URIs that records hold to each other stay valid.
// - `applyWrites` has no per-record `swapRecord`, so in a plan sent as `applyWrites` an update is not
//   guarded against a concurrent change to that record. `plan.swapCommit` is the only guard
//   `applyWrites` has, and it is repo-wide: any other member's write to the group makes it stale. So
//   the target forwards a `swapCommit` only when the plan carries one, and operations do not put one
//   in a plan for this target by default (`WriteTarget.guardsWithHead` is false). The caller's own
//   `WriteOptions.swapCommit` does reach the plan, and so is the one way to guard such a plan.
// - A single guarded update (see `isGuardedSingleUpdate`) is sent as `putRecord` with `swapRecord`,
//   which only a change to that record itself makes stale.
// - A single delete keeps `deleteRecord` with `swapRecord`, because `applyWrites` has no way to say "only if
//   it still has this CID". It also forwards the caller's `swapCommit`.
// - Reads (`readHead`, `recordExists`) go to the organization's own PDS, never through CGS.
import type { Client, DidString, XrpcOptions } from "@atproto/lex";
import { app } from "@hypercerts-org/certified-group-service";
import type { BlobData } from "../blob/upload-blob.js";
import type { ResolvedCgsConfig, SDKContext } from "../context.js";
import { ServiceAuthError, WriteOutcomeUnknownError, WriteRejectedError } from "../errors.js";
import {
  type CgsRequestAuth,
  cgsRequestAuth,
  type RequestPurpose,
  type WriteKind,
} from "./cgs-auth.js";
import { postCgs } from "./cgs-post.js";
import { describeError, property } from "./describe.js";
import type { PreparedRecord } from "./prepare-record.js";
import { resolutionFailure } from "./resolution.js";
import {
  clientForRepo,
  type PdsClients,
  parseRecordUri,
  type StrongRef,
} from "./resolve-record-ref.js";
import { assertWithinWriteLimit } from "./submit-writes.js";
import { uploadVia } from "./upload-via.js";
import {
  classifyDeleteFailure,
  commitOf,
  type DeleteTarget,
  isGuardedSingleUpdate,
  type PlannedUpdate,
  readHead,
  recordExists,
  submitRequest,
  toAlreadyExists,
  type WritePlan,
  type WriteTarget,
} from "./write-target.js";

const CGS_SERVICE = "the Certified Group Service";

// The group lexicons come from CGS's own package: `Client` bundles only `com.atproto.*`. All of them
// take `repo` on the querystring (so an API-key request finds its group); the record writes also
// take it in the body.
const applyWrites = app.certified.group.repo.applyWrites.main;
const putRecord = app.certified.group.repo.putRecord.main;
const deleteRecord = app.certified.group.repo.deleteRecord.main;
const uploadBlob = app.certified.group.repo.uploadBlob.main;

type CgsMethod = typeof applyWrites | typeof putRecord | typeof deleteRecord | typeof uploadBlob;

// A CGS call's options as the method's schema types them, with `repo` required in `params`.
type CgsOptions<M extends CgsMethod> = XrpcOptions<M> & { params: { repo: DidString } };

/**
 * The target for the organization repo `repo`, written through the Certified Group Service at
 * `cgs`. `operation` names the public function in error messages.
 *
 * Boundaries:
 * - Atomic. `submit` sends the creates, then the updates, in plan order, as one `applyWrites`
 *   request that CGS commits all at once or not at all, so a failure leaves the repo as it was.
 *   It never splits a plan: more than 200 writes throw TypeError before anything is sent.
 * - `plan.swapCommit` is forwarded when the plan has one and never added by the target. It is
 *   repo-wide, so another member's write since the head was read fails the request with
 *   `InvalidSwap` (CGS passes the PDS's HTTP 400 on, so it is a rejection, not an unknown
 *   outcome, and no read-back follows).
 * - `plan.updates[].swapRecord` is sent only by a single update with no creates, as `putRecord`
 *   (below). In an `applyWrites` request it is not: there is no per-record check, so an update
 *   replaces whatever version the record has by then. A delete keeps its `swapRecord`.
 * - A single update to a record the caller read, with no creates, is one `putRecord` with that
 *   `swapRecord` (and the plan's `swapCommit`, if any), as on `pdsTarget`: a stale record is
 *   WriteRejectedError with `code` `InvalidSwap` and nothing is written. CGS also answers
 *   `InvalidSwap` to a member who updates a record it has no author row for (written before the
 *   group was registered, or outside CGS): it treats the call as a create and sends
 *   `swapRecord: null`. The message names both causes and does not promise that calling again
 *   works. A lost answer is WriteOutcomeUnknownError, with no read-back (calling again
 *   is advised only when `plan.retrySafe` says so; the default for an update is not).
 * - A request with creates that ends without a usable answer (CGS answers a taken key with HTTP 502,
 *   the same as a server fault) is read back from the organization's PDS: every create and update
 *   stored with the CID the SDK computed means the batch landed, another CID at a created key is
 *   RecordAlreadyExistsError (worded as not proven, see `toAlreadyExists`), and anything else is
 *   WriteOutcomeUnknownError.
 * - A create-only plan (`plan.createOnly`) checks first that its key is free on the organization's
 *   PDS and throws RecordAlreadyExistsError if not: `applyWrites` cannot say "only if absent" in a
 *   way that tells a taken key from a fault, and without the check the read-back above could not
 *   tell a record that was already there from one this call wrote. Two racing calls can still both
 *   pass it.
 * - Calling again after an unknown outcome is advised only when `plan.retrySafe` says so (a
 *   create-only plan defaults to safe), as on `pdsTarget`.
 * - `delete` sends `swapRecord` when `target.cid` is given and `swapCommit` when the target has one.
 *   A 403 on a delete is reported as `WriteRejectedError`, with no read-back.
 * - CGS checks every write's role and API-key scope before it applies any, and one refused write
 *   refuses the whole request (HTTP 403): WriteRejectedError, nothing written.
 * - Never retries. Failure classification is shared with `pdsTarget`.
 * - A failure to get the credential (the service-auth token) throws ServiceAuthError before
 *   anything is sent for that request.
 * - Under an API key, a 401 or 403 is reported as WriteRejectedError with a message that names the key
 *   by `cgsk_<ref>` only, never its secret.
 */
export function cgsTarget(
  context: SDKContext,
  cgs: ResolvedCgsConfig,
  repo: DidString,
  operation: string,
): WriteTarget {
  const pdsClients: PdsClients = new Map();
  const orgPds = () => clientForRepo(context, repo, pdsClients);
  // Chosen once: a target never falls back from one credential to another.
  const auth = cgsRequestAuth(context, cgs, operation);

  const target: WriteTarget = {
    did: repo,
    // A group's repo is written by every member, so a repo-wide commit check would fail for
    // reasons unrelated to the call. It is forwarded only when a plan carries one.
    guardsWithHead: false,
    readHead: async () => {
      let client: Client;
      try {
        client = await orgPds();
      } catch (error) {
        // The organization's PDS could not be found; readHead's own failures name the operation.
        throw resolutionFailure(`${operation}: ${describeError(error)}`, error, repo);
      }
      return readHead(client, repo, operation);
    },
    recordExists: async (collection, rkey) => recordExists(await orgPds(), repo, collection, rkey),
    uploadBlob: async (body: BlobData, mimeType) => {
      let mime = "";
      try {
        return await uploadVia(
          async (data, encoding) => {
            mime = encoding;
            return (await call(uploadBlob, { params: { repo }, body: data, encoding })).blob;
          },
          body,
          mimeType,
          CGS_SERVICE,
        );
      } catch (error) {
        if (error instanceof ServiceAuthError) throw error;
        throw error instanceof Error ? explainRefusal(error, { mime }) : error;
      }
    },
    submit: (plan) => (isGuardedSingleUpdate(plan) ? submitGuardedUpdate(plan) : submitBatch(plan)),
    delete: (deleteTarget) => deleteOne(deleteTarget),
  };
  return target;

  // Authenticates one request with the target's credential and posts it to CGS.
  async function call<const M extends CgsMethod>(method: M, options: CgsOptions<M>) {
    return post(await auth.forRequest(method.nsid, repo), method, options);
  }

  async function post<const M extends CgsMethod>(
    credential: Awaited<ReturnType<CgsRequestAuth["forRequest"]>>,
    method: M,
    options: CgsOptions<M>,
  ) {
    return postCgs(context, cgs, credential, method, options);
  }

  // Words a 401 or 403 the way the credential's kind needs; any other failure is returned as it is.
  function explainRefusal(error: Error, purpose: RequestPurpose): Error {
    const cause = error.cause;
    const status = property(cause, "status");
    if (status !== 401 && status !== 403) return error;
    const message = auth.explainRefusal(operation, {
      status,
      cgsMessage: String(property(cause, "message")),
      repo,
      purpose,
    });
    if (message === undefined) return error;
    const attempted = error instanceof WriteRejectedError ? error.attempted : [];
    const causeCode = property(cause, "error");
    const code = typeof causeCode === "string" ? causeCode : undefined;
    return new WriteRejectedError(message, attempted, { status, code }, { cause: error.cause });
  }

  async function submitBatch(plan: WritePlan): Promise<void> {
    assertWithinWriteLimit(
      operation,
      plan.creates.length + plan.updates.length + (plan.deletes?.length ?? 0),
    );
    // A create-only plan relies on this check that its key is free: see the boundaries above.
    if (plan.createOnly) {
      for (const record of plan.creates) {
        const taken = await checkKeyFree(record);
        if (taken !== undefined) throw taken;
      }
    }
    // Outside the classified request: no credential means nothing was sent.
    const credential = await auth.forRequest(applyWrites.nsid, repo);
    try {
      await submitRequest(
        operation,
        {
          created: plan.creates.map(({ ref }) => ref),
          updated: plan.updates.map(({ record }) => record.ref),
          deleted: plan.deletes?.map(({ ref }) => ref),
          ...commitOf(plan),
          fixedKey: plan.createOnly,
          service: CGS_SERVICE,
        },
        async () => (await post(credential, applyWrites, batchOf(plan))).results,
        plan.retrySafe ?? plan.createOnly,
        plan.retrySafeReason,
      );
    } catch (error) {
      const failure =
        error instanceof WriteOutcomeUnknownError &&
        plan.creates.length > 0 &&
        !plan.deletes?.length
          ? await readBackWrites(plan, error)
          : explainRefusal(asError(error), { writes: writesOf(plan) });
      if (failure !== undefined) throw failure;
    }
  }

  // One update to a record the caller read: `putRecord` with `swapRecord`, so only a change to that
  // record itself fails it. Mirrors the PDS target's `submitGuardedUpdate`.
  async function submitGuardedUpdate(plan: WritePlan): Promise<void> {
    const [{ record, swapRecord, noun }] = plan.updates as [PlannedUpdate, ...PlannedUpdate[]];
    const credential = await auth.forRequest(putRecord.nsid, repo);
    try {
      await submitRequest(
        operation,
        {
          created: [],
          updated: [record.ref],
          ...commitOf(plan),
          staleRecord: { uri: record.ref.uri, noun: noun ?? "record", callerMayBeRefused: true },
          service: CGS_SERVICE,
        },
        async () => [
          await post(credential, putRecord, {
            params: { repo },
            body: {
              repo,
              collection: record.collection,
              rkey: record.rkey,
              record: record.value,
              ...(swapRecord === undefined ? {} : { swapRecord }),
              ...(plan.swapCommit === undefined ? {} : { swapCommit: plan.swapCommit }),
            },
          }),
        ],
        plan.retrySafe ?? false,
        plan.retrySafeReason,
      );
    } catch (error) {
      throw explainRefusal(asError(error), { writes: writesOf(plan) });
    }
  }

  // The writes in the order CGS reports their results, which the result check relies on.
  function batchOf({
    creates,
    updates,
    deletes = [],
    swapCommit,
  }: WritePlan): CgsOptions<typeof applyWrites> {
    const write = ({ collection, rkey, value }: PreparedRecord) => ({ collection, rkey, value });
    return {
      params: { repo },
      body: {
        repo,
        writes: [
          ...creates.map((record) => ({
            $type: "app.certified.group.repo.applyWrites#create" as const,
            ...write(record),
          })),
          ...updates.map(({ record }) => ({
            $type: "app.certified.group.repo.applyWrites#update" as const,
            ...write(record),
          })),
          ...deletes.map(({ collection, rkey }) => ({
            $type: "app.certified.group.repo.applyWrites#delete" as const,
            collection,
            rkey,
          })),
        ],
        ...(swapCommit === undefined ? {} : { swapCommit }),
      },
    };
  }

  // Resolves to the error to report when the key is taken or cannot be checked, else undefined.
  async function checkKeyFree({
    collection,
    rkey,
    ref,
  }: PreparedRecord): Promise<Error | undefined> {
    let found: StrongRef | undefined;
    try {
      found = await target.recordExists(collection, rkey);
    } catch (error) {
      const message = `${operation}: cannot check whether ${ref.uri} already exists (${describeError(error)}), so nothing was sent for it to ${CGS_SERVICE}.`;
      return resolutionFailure(message, error, ref.uri);
    }
    if (found === undefined) return undefined;
    return toAlreadyExists(operation, ref.uri, {
      attempted: [ref],
      status: 400,
      code: "RecordAlreadyExists",
    });
  }

  // CGS answers a create at a taken key with 502, like a server fault, and refuses the whole request,
  // so the stored records decide. The request is atomic: every create and update stored with the CID
  // the SDK computed means it landed, and another CID at a created key means that record is the likely
  // reason it did not. The updates count too: matching creates alone can be another call's identical
  // record at a fixed key (a vocabulary tag) while this batch was refused.
  // Resolves to undefined when the request landed, else to the error to report.
  async function readBackWrites(
    plan: WritePlan,
    unknown: WriteOutcomeUnknownError,
  ): Promise<Error | undefined> {
    const { creates } = plan;
    const writes = [...creates, ...plan.updates.map(({ record }) => record)];
    let stored: (StrongRef | undefined)[];
    try {
      stored = await Promise.all(
        writes.map(({ collection, rkey }) => target.recordExists(collection, rkey)),
      );
    } catch {
      return unknown;
    }
    const taken = creates.findIndex(
      ({ ref }, i) => stored[i] !== undefined && stored[i]?.cid !== ref.cid,
    );
    const blocker = creates[taken];
    if (blocker !== undefined) {
      return toAlreadyExists(operation, blocker.ref.uri, {
        attempted: unknown.attempted,
        status: 400,
        code: "InvalidSwap",
        cause: unknown,
      });
    }
    return writes.every(({ ref }, i) => stored[i]?.cid === ref.cid) ? undefined : unknown;
  }

  async function deleteOne(target: DeleteTarget): Promise<void> {
    const { uri, cid, swapCommit } = target;
    const parsed = parseRecordUri(uri, operation);
    const credential = await auth.forRequest(deleteRecord.nsid, repo);
    try {
      await post(credential, deleteRecord, {
        params: { repo },
        body: {
          repo,
          collection: parsed.collection,
          rkey: parsed.rkey,
          ...(cid === undefined ? {} : { swapRecord: cid }),
          ...(swapCommit === undefined ? {} : { swapCommit }),
        },
      });
    } catch (error) {
      const failure = classifyDeleteFailure(operation, error, parsed.atUri, target, CGS_SERVICE);
      throw explainRefusal(failure, {
        writes: [{ action: "delete", collection: parsed.collection }],
      });
    }
  }
}

// What a plan's writes are, for a refusal that has to name the scopes or roles they need.
function writesOf({ creates, updates, deletes = [] }: WritePlan): WriteKind[] {
  return [
    ...creates.map(({ collection }) => ({ action: "create" as const, collection })),
    ...updates.map(({ record }) => ({ action: "update" as const, collection: record.collection })),
    ...deletes.map(({ collection }) => ({ action: "delete" as const, collection })),
  ];
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
