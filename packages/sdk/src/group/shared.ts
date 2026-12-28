// Shared validation, transport and error mapping for the @hypercerts-org/sdk/group operations.
// Every operation calls CGS through the context's existing credential (a fresh service-auth token
// per request, or the group's API key with `repo` on the query and in the procedure body).
import {
  type DidString,
  l,
  type NsidString,
  type Procedure,
  type Query,
  type XrpcOptions,
  type XrpcResponseBody,
} from "@atproto/lex";
import type { ResolvedCgsConfig, SDKContext } from "../context.js";
import {
  InvalidInputError,
  ServiceAuthError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "../errors.js";
import { type CgsRequestAuth, cgsRequestAuth } from "../internal/cgs-auth.js";
import { postCgs } from "../internal/cgs-post.js";
import { describeError, property } from "../internal/describe.js";
import { definiteRejection } from "../internal/write-target.js";

/** A strict DID validator for the group repository and member fields. */
export const didInput = l.string({ format: "did" });

/** The roles `addGroupMember` and `setGroupMemberRole` may assign. */
export const assignableRoleInput = l.enum(["member", "admin"]);

/** Optional pagination fields shared by both list operations. */
export const paginationFields = {
  limit: l.optional(l.integer({ minimum: 1, maximum: 100 })),
  cursor: l.optional(l.string()),
};

/** The pagination input fields. */
export interface PaginationInput {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/** The query parameters to send for one page, omitting absent pagination fields. */
export function paginationParams({ limit, cursor }: PaginationInput) {
  return {
    ...(limit === undefined ? {} : { limit }),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

/** What a group operation needs the signed-in account or API key's member to be allowed to do. */
export interface GroupAction {
  /** The CGS XRPC method NSID, for messages and the service-auth scope. */
  readonly lxm: NsidString;
  /** Whether the request changes CGS state (add/remove/set) or only reads it (list). */
  readonly changes: boolean;
  /** Sentence saying who may make the request, shown on a 403 from a session. */
  readonly requiredRole: (repo: DidString | undefined) => string;
  /** Completes "it is not known whether ..." for a mutation with no usable answer. */
  readonly change?: ((details: GroupDetails) => string) | undefined;
  /** What a failed read was trying to read, for messages. */
  readonly reading?: string | undefined;
}

/** The repository and member a failed call named, when it had them. */
export interface GroupDetails {
  readonly repo?: DidString | undefined;
  readonly memberDid?: DidString | undefined;
}

/** The context and credential of one group operation call. */
export interface GroupCall {
  readonly context: SDKContext;
  readonly cgs: ResolvedCgsConfig;
  readonly operation: string;
  readonly action: GroupAction;
  readonly auth: CgsRequestAuth;
}

/**
 * Checks the context for a group operation and chooses its credential once. Fails before any
 * request when `cgs` is missing, the client has no session, or a session-only operation is called
 * with an API-key context.
 */
export function startGroupCall(
  context: SDKContext,
  operation: string,
  action: GroupAction,
  options: { readonly sessionOnly?: boolean } = {},
): GroupCall {
  const cgs = context.cgs;
  if (cgs === undefined) {
    throw new TypeError(
      `${operation}: the context has no \`cgs\`, so it cannot call the Certified Group Service. Create it with \`createSDKContext({ client, cgs: { url, did } })\`, or with \`cgs.auth: { kind: "apiKey", key }\` to act as a group member without a session. Nothing was sent.`,
    );
  }
  if (cgs.auth?.kind === "apiKey") {
    if (options.sessionOnly === true) {
      throw new TypeError(
        `${operation}: this operation needs a signed-in account, but the context authenticates to the Certified Group Service with an API key, which has no account of its own. Use a context created with \`client\` and service-auth CGS instead. Nothing was sent.`,
      );
    }
  } else if (context.client === undefined || context.client.did === undefined) {
    throw new Error(
      `${operation}: the client is not authenticated, so there is no account to ask for a service-auth token. Sign in first, then create the context with \`createSDKContext({ client: new Client(session) })\`. Nothing was sent.`,
    );
  }
  return { context, cgs, operation, action, auth: cgsRequestAuth(context, cgs, operation) };
}

/** Validates an operation's input schema, naming the operation and field in the InvalidInputError. */
export function parseGroupInput<T>(operation: string, schema: l.Schema<T>, input: unknown): T {
  const result = schema.safeValidate(input);
  if (result.success) return result.value as T;
  throw new InvalidInputError(`${operation}: invalid input: ${describeError(result)}.`, {
    cause: result,
  });
}

/**
 * Sends one request to CGS with a fresh credential and returns its validated response body.
 * Refusals become WriteRejectedError; a mutation with no usable answer becomes
 * WriteOutcomeUnknownError; a read with no usable answer becomes an Error. ServiceAuthError from
 * the token request passes through untouched.
 */
export async function sendGroup<M extends Query | Procedure>(
  call: GroupCall,
  method: M,
  options: XrpcOptions<M>,
  repo: DidString | undefined,
  details: GroupDetails = {},
): Promise<XrpcResponseBody<M>> {
  const credential = await call.auth.forRequest(method.nsid, repo);
  try {
    return await postCgs(call.context, call.cgs, credential, method, options);
  } catch (error) {
    throw groupFailure(call, error, repo, { ...details, ...(repo === undefined ? {} : { repo }) });
  }
}

/**
 * The error for a mutation whose request got a 2xx answer the SDK cannot use. The change may have
 * been applied; the SDK never retries it.
 */
export function mutationResponseFailure(
  call: GroupCall,
  repo: DidString,
  cause: unknown,
  details: GroupDetails = {},
): WriteOutcomeUnknownError {
  const effect = call.action.change?.({ ...details, repo }) ?? "the change was applied";
  return new WriteOutcomeUnknownError(
    `${call.operation}: the Certified Group Service accepted the request but returned a response the SDK cannot use (${describeError(cause)}), so it is not known whether ${effect}. Check the result with listGroupMembers before calling again. The SDK does not retry.`,
    [],
    { cause },
  );
}

function stringProperty(value: unknown, name: string): string {
  const found = property(value, name);
  return typeof found === "string" ? found : "";
}

function groupFailure(
  call: GroupCall,
  error: unknown,
  repo: DidString | undefined,
  details: GroupDetails,
): Error {
  if (error instanceof ServiceAuthError) return error;
  const rejection = definiteRejection(error);
  if (rejection !== undefined) {
    const explanation =
      rejection.status === 401 || rejection.status === 403
        ? call.auth.explainRefusal(call.operation, {
            status: rejection.status,
            cgsMessage: stringProperty(error, "message"),
            repo,
            purpose: { rpc: call.action.lxm },
          })
        : undefined;
    const message = explanation ?? rejectionMessage(call, rejection, repo, details, error);
    return new WriteRejectedError(message, [], rejection, { cause: error });
  }
  const reason = describeError(error);
  if (call.action.changes) {
    const effect = call.action.change?.(details) ?? "the change was applied";
    return new WriteOutcomeUnknownError(
      `${call.operation}: no usable answer from the Certified Group Service (${reason}), so it is not known whether ${effect}. Check the result with listGroupMembers before calling again. The SDK does not retry.`,
      [],
      { cause: error },
    );
  }
  return new Error(
    `${call.operation}: no usable answer from the Certified Group Service (${reason}), so ${call.action.reading ?? "the page"} could not be read. Call again to read it. The SDK does not retry.`,
    { cause: error },
  );
}

function rejectionMessage(
  call: GroupCall,
  { status, code }: { readonly status: number; readonly code: string | undefined },
  repo: DidString | undefined,
  { memberDid }: GroupDetails,
  error: unknown,
): string {
  const { operation, action } = call;
  const http = `HTTP ${status}: ${describeError(error)}`;
  const target = memberDid === undefined ? "the member" : memberDid;
  const group = repo ?? "the group";
  switch (code) {
    case "MemberAlreadyExists":
      return `${operation}: ${target} is already a member of ${group} (${http}). Nothing was changed. Use setGroupMemberRole to change an existing member's role, or listGroupMembers to see the current members.`;
    case "MemberNotFound":
      return `${operation}: ${target} is not a member of ${group} (${http}). Nothing was changed. Check the DID and call listGroupMembers to see the current members.`;
    case "CannotRemoveOwner":
      return `${operation}: ${target} is the owner of ${group} and cannot be removed (${http}). Nothing was changed. Ownership transfers are managed through the Certified Group Service, which this SDK does not wrap.`;
    case "CannotModifyOwner":
      return `${operation}: the owner of ${group} cannot have their role changed (${http}). Nothing was changed. This helper assigns "member" or "admin" to non-owners; ownership transfers are managed through the Certified Group Service.`;
    case "CannotPromoteToOwner":
      return `${operation}: the Certified Group Service does not let this call assign the "owner" role (${http}). Nothing was changed. Pass "member" or "admin"; ownership transfers are managed through the Certified Group Service.`;
    case "InvalidRole":
      return `${operation}: the Certified Group Service rejected the role for ${target} in ${group} (${http}). Nothing was changed. This helper accepts only "member" and "admin".`;
    default:
      break;
  }
  if (status === 401 || code === "Unauthorized" || code === "AuthenticationRequired") {
    return `${operation}: the Certified Group Service did not accept the request to ${action.lxm} (${http}). Nothing was changed. Sign in again or check the context's credentials, then call again.`;
  }
  if (status === 403) {
    return `${operation}: the Certified Group Service refused ${action.lxm} (${http}). Nothing was changed. ${action.requiredRole(repo)} The Certified Group Service decides roles; the SDK does not check them before sending the request.`;
  }
  return `${operation}: the Certified Group Service rejected ${action.lxm} (${http}). Nothing was changed. Fix the cause and call again.`;
}
