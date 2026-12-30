import {
  type CidString,
  type DidString,
  isDidString,
  type l,
  type RecordKeyString,
  type TypedBlobRef,
} from "@atproto/lex";
import type { ResolvedCgsConfig, SDKContext } from "../context.js";
import { InvalidInputError, SignatureError } from "../errors.js";
import type { WriteOptions } from "../write-options.js";
import { cgsTarget } from "./cgs-target.js";
import { describeError, describeValue } from "./describe.js";
import { cidString } from "./input.js";
import { type PreparedRecord, prepareRecord, prepareUpdate } from "./prepare-record.js";
import { assertRecordUriOfType, parseRecordUri } from "./resolve-record-ref.js";
import { hasClient, pdsTarget, type WriteTarget } from "./write-target.js";

/**
 * What every step of one creation call shares: the client's repo, the timestamp used as the
 * default `createdAt` of every record the call creates, where the call writes (`target`), the
 * public function's name for error messages, and the call's uploads.
 */
export interface BuildContext {
  readonly context: SDKContext;
  readonly did: DidString;
  /** Where this call writes, reads for writing and uploads blobs. `target.did` is `did`. */
  readonly target: WriteTarget;
  /**
   * The commit the caller wants the write conditional on (`WriteOptions.swapCommit`). It takes the
   * place of the head the SDK would read (see `readCommitGuard`), and `submitWrites`,
   * `submitCreateOnly` and `submitDelete` send it when the operation gave no commit of its own.
   */
  readonly swapCommit: CidString | undefined;
  readonly createdAt: string;
  readonly operation: string;
  /** The uploads of this call by `Blob` object, so a file used twice is uploaded once. */
  readonly uploads: Map<Blob, Promise<TypedBlobRef>>;
}

/**
 * Starts a creation call. Fails before any request is sent when the client is not authenticated,
 * or when `options.repo` names an organization and the context has no `cgs`, so a missing session
 * or setup is not discovered after blobs were uploaded.
 *
 * `options.repo` absent or the client's own DID: the target is the account's own repo. Any other
 * DID: the target is that repo through the Certified Group Service.
 *
 * With an API-key `cgs` context no client is needed, and `options.repo` is required.
 *
 * Throws Error when the client has no DID, InvalidInputError when `options.repo` is not a DID or
 * `options.swapCommit` is not a CID, and TypeError when the context is not set up for
 * `options.repo`: it names another repo and there is no `cgs`, or it is missing with an API key.
 */
export function createBuildContext(
  context: SDKContext,
  operation: string,
  options?: WriteOptions,
): BuildContext {
  const target = selectTarget(context, operation, options);
  return {
    context,
    did: target.did,
    target,
    swapCommit: checkedSwapCommit(operation, options?.swapCommit),
    createdAt: new Date().toISOString(),
    operation,
    uploads: new Map(),
  };
}

function selectTarget(
  context: SDKContext,
  operation: string,
  options: WriteOptions | undefined,
): WriteTarget {
  const repo: unknown = options?.repo;
  if (context.cgs?.auth?.kind === "apiKey")
    return apiKeyTarget(context, context.cgs, operation, repo);
  if (!hasClient(context) || context.client.did === undefined) {
    throw new Error(
      `${operation}: the client is not authenticated, so there is no repository to write to. Sign in first, then create the context with \`createSDKContext({ client: new Client(session) })\`.`,
    );
  }
  const own = context.client.did;
  if (repo === undefined || repo === own) {
    return pdsTarget(context, own, operation);
  }
  assertRepoDid(operation, repo);
  if (context.cgs === undefined) {
    throw new TypeError(
      `${operation}: \`repo\` is ${repo}, which is not the signed-in account (${own}), so the write goes through the Certified Group Service, but the context has no \`cgs\`. Create it with \`createSDKContext({ client, cgs: { url, did } })\`. Nothing was sent.`,
    );
  }
  return cgsTarget(context, context.cgs, repo, operation);
}

function checkedSwapCommit(operation: string, value: unknown): CidString | undefined {
  if (value === undefined) return undefined;
  const result = cidString.safeValidate(value);
  if (result.success) return result.value as CidString;
  throw new InvalidInputError(
    `${operation}: \`swapCommit\` must be the CID of the repository's latest commit, as returned by com.atproto.sync.getLatestCommit, but received ${describeValue(value)}. Nothing was sent.`,
    { cause: result },
  );
}

function assertRepoDid(operation: string, repo: unknown): asserts repo is DidString {
  if (typeof repo === "string" && isDidString(repo)) return;
  throw new InvalidInputError(
    `${operation}: \`repo\` must be the DID of a repository, for example "did:plc:abc123", but received ${describeValue(repo)}. Handles are not accepted. Nothing was sent.`,
  );
}

// An API-key context writes only to a group, whatever else it holds: it never falls back to a PDS.
function apiKeyTarget(
  context: SDKContext,
  cgs: ResolvedCgsConfig,
  operation: string,
  repo: unknown,
): WriteTarget {
  if (repo === undefined) {
    throw new TypeError(
      `${operation}: this context uses a Certified Group Service API key, which writes only to a group. Pass \`{ repo: groupDid }\`. Nothing was sent.`,
    );
  }
  assertRepoDid(operation, repo);
  return cgsTarget(context, cgs, repo, operation);
}

/**
 * Starts a creation call (see {@link createBuildContext}) and checks `input` against `schema`, so
 * a missing session or setup is reported before a bad input is.
 *
 * Throws what `createBuildContext` and `parseInput` throw.
 */
export function startCall<T>(
  context: SDKContext,
  operation: string,
  schema: l.Schema<T>,
  input: unknown,
  options: WriteOptions | undefined,
): { build: BuildContext; parsed: T } {
  const build = createBuildContext(context, operation, options);
  return { build, parsed: parseInput(build, "input", schema, input) };
}

/**
 * Checks caller data against an input schema. `field` names the data in the message, for example
 * `input` or `locations[1]`.
 *
 * Throws InvalidInputError with the schema's message, which includes the path of the offending
 * property.
 */
export function parseInput<T>(
  build: BuildContext,
  field: string,
  schema: l.Schema<T>,
  value: unknown,
): T {
  const result = schema.safeValidate(value);
  if (result.success) return result.value as T;
  throw new InvalidInputError(`${build.operation}: invalid ${field}: ${describeError(result)}.`, {
    cause: result,
  });
}

/**
 * Refuses the fields of `refused` in a caller's `input`, with advice, because the input schema's
 * "unknown field" message would not say why a field is not accepted or what to use instead.
 * `refused` maps each field to the advice that completes "input.<field> is not accepted: ...".
 * Call it before `parseInput`. Throws InvalidInputError; nothing was sent.
 */
export function refuseFields(
  build: BuildContext,
  input: unknown,
  refused: Readonly<Record<string, string>>,
): void {
  if (typeof input !== "object" || input === null) return;
  for (const [field, advice] of Object.entries(refused)) {
    if (field in input) {
      throw new InvalidInputError(`${build.operation}: input.${field} is not accepted: ${advice}.`);
    }
  }
}

/**
 * Names the repository a call writes to, for error messages that print `build.did`: "the
 * signed-in account" for the client's own repo, the organization repo when `{ repo }` chose it.
 */
export function describeWrittenRepo(build: BuildContext): string {
  return build.did === build.context.client?.did
    ? `the signed-in account (${build.did})`
    : `the organization repo ${build.did} (written via { repo })`;
}

/**
 * Says what a refusal made after the read but before the write left behind, to complete a sentence
 * such as "..., so <this>.": nothing was written and, when the call uploaded blobs first
 * (`afterUploads`), that those are not rolled back.
 */
export function nothingWritten(afterUploads: boolean): string {
  return afterUploads
    ? "nothing was written (blobs uploaded earlier in this call are not rolled back)"
    : "nothing was written";
}

/**
 * Splits `uri` into its parts (see `parseRecordUri`) and checks that it names a record of
 * `collection` in the signed-in account's own repo, before any request is sent.
 *
 * For operations that change a record the caller names by URI. The caller words the two
 * refusals, because what to do about each depends on the operation.
 *
 * Throws InvalidInputError: what `parseRecordUri` throws, or the message `reject` gives for a
 * record of another collection (`reject.collection`, given that collection) or of another account
 * (`reject.repository`, given its DID). `reject.collection` may be a function that words the whole
 * message, or the text that completes "<field> points at ..., but " (see `assertRecordUriOfType`),
 * where `field` names the input field in that message (default `"uri"`).
 */
export function parseOwnRecordUri(
  build: BuildContext,
  uri: string,
  collection: string,
  reject: {
    collection: string | ((actual: string) => string);
    repository: (did: string) => string;
  },
  field = "uri",
) {
  const parsed = parseRecordUri(uri, build.operation);
  assertRecordUriOfType(build.operation, field, uri, [collection], reject.collection);
  if (parsed.did !== build.did) throw new InvalidInputError(reject.repository(parsed.did));
  return parsed;
}

/**
 * The InvalidInputError for an updated version of an existing record that its lexicon rejects. Says
 * that no record was written, so every operation that changes a record words this refusal the same
 * way.
 */
export function invalidUpdatedRecord(
  build: BuildContext,
  noun: string,
  schema: l.RecordSchema,
  cause: unknown,
): InvalidInputError {
  return new InvalidInputError(
    `${build.operation}: the updated ${noun} is not a valid ${schema.$type} record: ${describeError(cause)}. No record was written.`,
    { cause },
  );
}

/**
 * Validates the updated version of an existing record against its lexicon and prepares it for
 * writing under the `rkey` it already has (see `prepareUpdate`). Every operation that rewrites a
 * record in place goes through here, so they all treat its `signatures` the same way: the
 * `createdVia` it carries signed the version that was read and is dropped, a new one is signed
 * before the CID is computed when the context has a `signer`, and the other entries stay.
 *
 * Throws InvalidInputError (see `invalidUpdatedRecord`) when the record is not valid for its
 * lexicon, and SignatureError when the signer fails.
 */
export async function prepareUpdated<S extends l.RecordSchema>(
  build: BuildContext,
  noun: string,
  schema: S,
  record: Omit<l.InferInput<S>, "$type">,
  rkey: RecordKeyString,
): Promise<PreparedRecord> {
  try {
    return await prepareUpdate(build.did, schema, record, rkey, build.context.signer);
  } catch (error) {
    if (error instanceof SignatureError) throw error;
    throw invalidUpdatedRecord(build, noun, schema, error);
  }
}

/**
 * Validates a record against its lexicon and prepares it for writing (see `prepareRecord`), at
 * `rkey` when the input chose the key.
 *
 * With a signer on the context, the record is signed too (see `prepareUpdate`).
 *
 * Throws InvalidInputError, naming `field`, when the record is not valid for its lexicon, and
 * SignatureError when the signer fails.
 */
export async function prepareChecked<S extends l.RecordSchema>(
  build: BuildContext,
  field: string,
  schema: S,
  record: Omit<l.InferInput<S>, "$type">,
  rkey?: RecordKeyString,
): Promise<PreparedRecord> {
  try {
    return await prepareRecord(build.did, schema, record, rkey, build.context.signer);
  } catch (error) {
    if (error instanceof SignatureError) throw error;
    throw new InvalidInputError(
      `${build.operation}: ${field} is not a valid ${schema.$type} record: ${describeError(error)}.`,
      { cause: error },
    );
  }
}
