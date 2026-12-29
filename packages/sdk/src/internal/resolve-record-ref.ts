import {
  type AtUriString,
  Client,
  type DidString,
  isDidString,
  isNsidString,
  isPlainObject,
  isRecordKeyString,
  type LexMap,
  l,
  type NsidString,
  type RecordKeyString,
} from "@atproto/lex";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import type { SDKContext } from "../context.js";
import { RecordResolutionError } from "../errors.js";
import { describeError, isRecordNotFound } from "./describe.js";
import { resolutionFailure } from "./resolution.js";
import { invokeFetch, resolvePds } from "./resolve-pds.js";

/** A pinned reference to one version of a record: its URI and the CID of that version. */
export type StrongRef = strongRef.Main;

const atUri = l.string({ format: "at-uri" });

/** A record as its PDS stores it: the reference that pins this version, and the full value. */
export interface StoredRecord {
  readonly ref: StrongRef;
  readonly value: LexMap;
}

/**
 * Reads the record at `uri` and returns its URI and current CID, for a record that references it.
 *
 * Internal: creation operations call this; it is not part of the public API.
 *
 * Boundaries: the same as `readRecord`, which does the reading. This keeps only the reference.
 *
 * `operation` names the calling operation in error messages. Throws what `readRecord` throws.
 */
export async function resolveRecordRef(
  context: SDKContext,
  uri: string,
  operation: string,
  pdsClients?: PdsClients,
): Promise<StrongRef> {
  return (await readRecord(context, uri, operation, pdsClients)).ref;
}

/**
 * Reads the record at `uri` and returns its reference and its full value, for an operation that
 * needs more than the CID (one that rewrites the record, for example).
 *
 * Internal: operations call this; it is not part of the public API. `operation` names the caller
 * in error messages.
 *
 * Boundaries:
 * - Reads with `com.atproto.repo.getRecord` from the PDS that hosts the record, the authoritative
 *   copy. A record in the client's own repo is read through `context.client`. For another
 *   account's record the owner's PDS is found from their DID document, through
 *   `context.didResolver` (by default plc.directory for `did:plc` and `/.well-known/did.json` for
 *   `did:web`, cached per context), and read without authentication, so only public records
 *   resolve. The client's PDS is not used for those reads because it would forward
 *   them to its AppView, which may not index the record or may return an outdated CID.
 * - Never falls back to an indexer: a failed read throws.
 * - Does not check the record's type or value, or whether the caller may reference it. That is
 *   the calling operation's decision, and it imposes no same-owner restriction.
 *
 * Throws TypeError for a URI that is not `at://<did>/<collection>/<rkey>` (handle authorities are
 * rejected because a stored reference must not change when the handle does), and
 * RecordResolutionError when the owner's PDS cannot be resolved, the record does not exist, the
 * read fails, or the PDS returns an invalid or mismatched record.
 */
export async function readRecord(
  context: SDKContext,
  uri: string,
  operation: string,
  pdsClients?: PdsClients,
): Promise<StoredRecord> {
  const { atUri: requested, did, collection, rkey } = parseRecordUri(uri, operation);
  let response: Awaited<ReturnType<Client["getRecord"]>>;
  try {
    const client = await clientForRepo(context, did, pdsClients);
    response = await client.getRecord(collection, rkey, { repo: did });
  } catch (error) {
    const reason = isRecordNotFound(error)
      ? "the record was not found"
      : `the read failed (${describeError(error)})`;
    throw resolutionFailure(`${operation}: cannot resolve ${uri}: ${reason}.`, error, uri);
  }
  const ref = checkedRecordRef(response.body, requested, operation);
  if (!isPlainObject(response.body.value)) {
    throw new RecordResolutionError(
      `${operation}: cannot resolve ${uri}: the PDS returned the record without a valid value object.`,
      { target: uri, reason: "invalid" },
    );
  }
  return { ref, value: response.body.value };
}

/** A read can only pin a reference or confirm a write at the exact URI requested. */
export function checkedRecordRef(
  body: unknown,
  requested: AtUriString,
  operation: string,
): StrongRef {
  // Checked here as well as by the client, because an application can turn off the client's
  // response validation and an unchecked reference would be written into a record.
  if (!strongRef.main.matches(body)) {
    throw new RecordResolutionError(
      `${operation}: cannot resolve ${requested}: the PDS returned the record without a valid URI and CID.`,
      { target: requested, reason: "invalid" },
    );
  }
  if (body.uri !== requested) {
    throw new RecordResolutionError(
      `${operation}: cannot resolve ${requested}: the PDS returned a different record (${body.uri}).`,
      { target: requested, reason: "invalid" },
    );
  }
  return { uri: requested, cid: body.cid };
}

/**
 * Clients for other accounts' PDSes, keyed by DID, so that reads of several records from one
 * account share a single DID resolution, including reads still in flight. Scope one map to one
 * operation: a DID's PDS can change.
 */
export type PdsClients = Map<DidString, Promise<Client>>;

export async function clientForRepo(
  context: SDKContext,
  did: DidString,
  pdsClients?: PdsClients,
): Promise<Client> {
  if (context.client?.did === did) return context.client;
  let pending = pdsClients?.get(did);
  if (pending === undefined) {
    pending = resolvePds(context, did).then(
      (pds) =>
        new Client({
          service: pds,
          fetch: (input, init) => invokeFetch(context.fetch, input, init),
        }),
    );
    pdsClients?.set(did, pending);
  }
  return pending;
}

/** The parts of a record URI, `at://<did>/<collection>/<rkey>`. */
export interface ParsedRecordUri {
  readonly atUri: AtUriString;
  readonly did: DidString;
  readonly collection: NsidString;
  readonly rkey: RecordKeyString;
}

/**
 * Splits a record URI into its parts without sending any request, or returns undefined unless
 * `uri` is `at://<did>/<collection>/<rkey>`. The one definition of a record URI; use it where an
 * invalid URI is an answer rather than an error, and {@link parseRecordUri} where it throws.
 */
export function tryParseRecordUri(uri: string): ParsedRecordUri | undefined {
  // `at-uri` alone also accepts handle authorities and URIs without a collection or record key.
  if (!atUri.matches(uri)) return undefined;
  const [did, collection, rkey, ...rest] = uri.slice("at://".length).split("/");
  if (
    rest.length === 0 &&
    did !== undefined &&
    isDidString(did) &&
    collection !== undefined &&
    isNsidString(collection) &&
    rkey !== undefined &&
    isRecordKeyString(rkey)
  ) {
    return { atUri: uri, did, collection, rkey };
  }
  return undefined;
}

/**
 * Splits a record URI into its parts without sending any request.
 *
 * Throws TypeError, naming `operation`, unless `uri` is `at://<did>/<collection>/<rkey>`.
 */
export function parseRecordUri(uri: string, operation: string): ParsedRecordUri {
  const parsed = tryParseRecordUri(uri);
  if (parsed === undefined) throw notARecordUri(uri, operation);
  return parsed;
}

/** The collection segment of a record URI, or undefined when it has none. Does not validate `uri`. */
export const collectionOf = (uri: string): string | undefined => uri.split("/")[3];

/**
 * Throws TypeError, naming `operation` and `label` (the input field), unless the record URI `uri`
 * is of one of the `allowed` types (any type when `allowed` is undefined). `expectation` completes
 * "..., but " in the message, for example `it must be of type <nsid>`. A function instead gives the
 * whole message for a record of another type, for callers that word the refusal themselves.
 *
 * Checks the collection segment only and does not validate the URI's authority or
 * shape: callers do that with `parseRecordUri`, before or after this check as suits their error
 * order. Sends no request.
 */
export function assertRecordUriOfType(
  operation: string,
  label: string,
  uri: string,
  allowed: readonly string[] | undefined,
  expectation: string | ((actual: string) => string),
): void {
  const actual = collectionOf(uri);
  if (actual !== undefined && (allowed === undefined || allowed.includes(actual))) return;
  if (actual !== undefined && typeof expectation === "function") {
    throw new TypeError(expectation(actual));
  }
  const target =
    actual === undefined ? "something that is not a record" : `a record of type ${actual}`;
  throw new TypeError(
    `${operation}: ${label} points at ${target}, but ${typeof expectation === "string" ? expectation : "it must be a record"}: ${uri}. Expected at://<did>/${allowed?.join("|") ?? "<collection>"}/<rkey>.`,
  );
}

function notARecordUri(uri: string, operation: string): TypeError {
  return new TypeError(
    `${operation}: ${JSON.stringify(uri)} is not a record URI. Expected at://<did>/<collection>/<rkey>, for example at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8. Handles are not accepted as the authority.`,
  );
}
