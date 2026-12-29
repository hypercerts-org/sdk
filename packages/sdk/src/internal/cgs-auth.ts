// How one request to the Certified Group Service (CGS) is authenticated. `cgsTarget` picks one
// `CgsRequestAuth` when it is built and never switches, so a key context never asks a PDS for a
// token and a session context never sends a key.
import {
  type Client,
  type DidString,
  fromBase64,
  isPlainObject,
  type NsidString,
} from "@atproto/lex";
import { com } from "@hypercerts-org/certified-group-service";
import type { ResolvedCgsConfig, SDKContext } from "../context.js";
import { ServiceAuthError } from "../errors.js";
import { describeError } from "./describe.js";

/**
 * The service id of CGS's DID document entry. The scope `aud` of an `rpc:` permission must be a
 * DID with a fragment, and the PDS matches a requested token's `aud` against the scope as given.
 */
const SERVICE_ID = "certified_group_service";

/**
 * The scope an OAuth session needs for one CGS method (`#` is written `%23` in a scope string).
 * Record writes use `applyWrites`, `putRecord`, `deleteRecord` and `uploadBlob`; the membership and
 * role helpers in `@hypercerts-org/sdk/group` use `app.certified.groups.membership.list`,
 * `app.certified.group.member.list`, `app.certified.group.member.add`,
 * `app.certified.group.member.remove` and `app.certified.group.role.set`.
 */
const scopeFor = (cgsDid: string, lxm: string) => `rpc:${lxm}?aud=${cgsDid}%23${SERVICE_ID}`;

// `aud` must stay a plain string in the package's definition: a `did:web:host#service` reference
// (the only form a scope can name) fails format `did` before the request is sent.
const getServiceAuth = com.atproto.server.getServiceAuth.main;

/** One record write of a CGS request: what it does to which collection. */
export interface WriteKind {
  readonly action: "create" | "update" | "delete";
  readonly collection: string;
}

/**
 * What a CGS request was for, so a refusal can say which scope was missing: the writes of an
 * `applyWrites` batch (CGS refuses the whole batch when it refuses one write, and does not say
 * which), the one write of a delete, a blob upload, or a membership/role method (`rpc` is its NSID).
 */
export type RequestPurpose =
  | { readonly writes: readonly WriteKind[] }
  | { readonly mime: string }
  | { readonly rpc: string };

type WritePurpose = Exclude<RequestPurpose, { readonly rpc: string }>;

/** A 401 or 403 from CGS: its status and its own message. */
export interface Refusal {
  readonly status: number;
  readonly cgsMessage: string;
  readonly repo?: DidString | undefined;
  readonly purpose: RequestPurpose;
}

export interface CgsRequestAuth {
  /** The headers that authenticate one request to `lxm`. Throws when none can be made, before anything is sent. */
  forRequest(lxm: NsidString, repo?: DidString): Promise<{ headers: Record<string, string> }>;
  /** Plain-language message for a refusal of this kind of credential, or undefined to keep the generic one. */
  explainRefusal(operation: string, refusal: Refusal): string | undefined;
}

// CGS verifies the signature and expiry. Only the SDK knows which account requested the token.
function matchesServiceToken(
  token: string,
  issuer: DidString | undefined,
  cgsDid: DidString,
  lxm: NsidString,
): boolean {
  if (!issuer || typeof token !== "string") return false;
  const payload = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/.exec(token)?.[1];
  if (!payload || payload.length % 4 === 1) return false;
  try {
    const bytes = fromBase64(payload, "base64url");
    const claims: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return (
      isPlainObject(claims) &&
      claims.iss === issuer &&
      (claims.aud === cgsDid || claims.aud === `${cgsDid}#${SERVICE_ID}`) &&
      claims.lxm === lxm
    );
  } catch {
    // A parse error can include parts of the token.
    return false;
  }
}

/**
 * A token from the signed-in account's own PDS (`getServiceAuth`, `aud` the service, `lxm` the
 * method), sent as `Authorization: Bearer`. Tokens are single-use, so one per request.
 */
export function serviceAuth(
  client: Client,
  cgs: ResolvedCgsConfig,
  operation: string,
): CgsRequestAuth {
  return {
    async forRequest(lxm) {
      const issuer = client.did;
      let token: string;
      try {
        const { body } = await client.xrpc(getServiceAuth, {
          params: { aud: `${cgs.did}#${SERVICE_ID}`, lxm },
          service: null,
          labelers: null,
        });
        token = body.token;
      } catch (error) {
        const methodAdvice = lxm.startsWith("app.certified.group.repo.")
          ? "The SDK uses one such scope per CGS method: applyWrites for creating records and for updates that go with other writes, putRecord for updating one record, deleteRecord for deleting and uploadBlob for blobs. The old createRecord scope is no longer used."
          : `Add the scope ${scopeFor(cgs.did, lxm)} to the session; each CGS method needs its own scope.`;
        throw new ServiceAuthError(
          `${operation}: cannot get a service-auth token for ${lxm} from the account's PDS (${describeError(error)}), so the ${lxm} request was not sent to the Certified Group Service (blobs uploaded earlier in this call stay uploaded). With OAuth, the session needs the scope ${scopeFor(cgs.did, lxm)}. ${methodAdvice}`,
          lxm,
          { cause: error },
        );
      }
      if (!matchesServiceToken(token, issuer, cgs.did, lxm)) {
        throw new ServiceAuthError(
          `${operation}: the PDS returned a malformed service-auth token or its issuer, audience or method did not match the request. The SDK did not send ${lxm} to the Certified Group Service.`,
          lxm,
        );
      }
      return { headers: { authorization: `Bearer ${token}` } };
    },
    explainRefusal(operation, { status, cgsMessage, repo, purpose }) {
      if (status === 401 && /audience does not match/i.test(cgsMessage)) {
        return `${operation}: the Certified Group Service did not accept the service-auth token (${cgsMessage}), so nothing was written. If this CGS uses a custom service DID, pass cgs.did.`;
      }
      if (status === 403 && "writes" in purpose && purpose.writes.length > 1) {
        return `${operation}: the Certified Group Service refused the request (HTTP 403: ${cgsMessage}). It checks the role for every write in a request and refuses all of them if it refuses one, so nothing was written, not even the writes your role allows (${listOf(purpose.writes.map(describeWrite))}). The signed-in account needs a role in ${repo ?? "the group"} that allows all of them: for example only an admin writes profile and organization records or replaces another member's record.`;
      }
      return undefined;
    },
  };
}

const listOf = (items: readonly string[]) => [...new Set(items)].join(", ");

const describeWrite = ({ action, collection }: WriteKind) => `${action} ${collection}`;

// The scopes a key needs for `writes`: one per collection and action.
const writeScopes = (writes: readonly WriteKind[]) =>
  writes.map(({ action, collection }) => `repo:${collection}?action=${action}`);

const isBatch = (purpose: RequestPurpose) => "writes" in purpose && purpose.writes.length > 1;

const oneOrMore = (purpose: RequestPurpose, one: string, several: string) =>
  isBatch(purpose) ? several : one;

// CGS refuses a whole request when it refuses one of its writes; say so when that matters.
const wholeRequest = (purpose: RequestPurpose) =>
  isBatch(purpose) ? " (CGS refuses the whole request when it refuses one write)" : "";

/** The non-secret part of a `cgsk_<ref>.<secret>` key, safe to show in a message. */
export const keyRefOf = (key: string) => key.slice(0, key.indexOf("."));

/**
 * The group's API key, sent as `X-API-Key`. No request to a PDS. The key never appears in a message:
 * only `cgsk_<ref>` does.
 */
export function apiKeyAuth(key: string): CgsRequestAuth {
  const ref = keyRefOf(key);
  return {
    forRequest: async () => ({ headers: { "x-api-key": key } }),
    explainRefusal: (operation, refusal) => apiKeyRefusalMessage(operation, ref, refusal),
  };
}

function apiKeyRefusalMessage(
  operation: string,
  ref: string,
  { status, cgsMessage, repo, purpose }: Refusal,
): string | undefined {
  if (status === 401) return apiKeyUnauthorizedMessage(operation, ref, repo, purpose);
  if ("rpc" in purpose) {
    return apiKeyRpcRefusalMessage(operation, ref, repo, status, cgsMessage, purpose.rpc);
  }
  return apiKeyWriteRefusalMessage(operation, ref, repo, cgsMessage, purpose);
}

function apiKeyUnauthorizedMessage(
  operation: string,
  ref: string,
  repo: DidString | undefined,
  purpose: RequestPurpose,
): string {
  const effect = "rpc" in purpose ? "Nothing was changed." : "Nothing was written.";
  return `${operation}: the Certified Group Service did not accept the API key ${ref}: it is unknown, revoked, or belongs to another group than ${repo ?? "the group"}. ${effect} Check the key and \`repo\`, or create a new key.`;
}

function apiKeyRpcRefusalMessage(
  operation: string,
  ref: string,
  repo: DidString | undefined,
  status: number,
  cgsMessage: string,
  rpc: string,
): string | undefined {
  if (status !== 403) return undefined;
  const group = repo ?? "the group";
  if (/not a member/i.test(cgsMessage)) {
    return `${operation}: the member who created the API key ${ref} is no longer a member of ${group}, so the key no longer works and nothing was changed. Create a new key as a current member.`;
  }
  const rpcScope = `rpc:${rpc}`;
  if (/scopes do not permit/i.test(cgsMessage)) {
    return `${operation}: the API key ${ref} lacks the RPC scope ${rpcScope} needed for ${rpc}, so nothing was changed. Create a key with the scope ${rpcScope}.`;
  }
  if (/Role '.*' cannot perform/i.test(cgsMessage)) {
    return `${operation}: the member who created the API key ${ref} lacks the role in ${group} that ${rpc} needs (member.add and member.remove need admin or owner; role.set needs the owner; a key never exceeds its member's current role), so nothing was changed.`;
  }
  return `${operation}: the Certified Group Service refused ${rpc} with the API key ${ref}: the key lacks the RPC scope ${rpcScope}, or its member's role in ${group} does not allow it. Nothing was changed.`;
}

function apiKeyWriteRefusalMessage(
  operation: string,
  ref: string,
  repo: DidString | undefined,
  cgsMessage: string,
  purpose: WritePurpose,
): string | undefined {
  const group = repo ?? "the group";
  const scopes = "mime" in purpose ? [`blob:${purpose.mime}`] : writeScopes(purpose.writes);
  const missing = `${scopes.length === 1 ? "the scope" : "the scopes"} ${listOf(scopes)}`;
  if (/not a member/i.test(cgsMessage)) {
    return `${operation}: the member who created the API key ${ref} is no longer a member of ${group}, so the key no longer works and nothing was written. Create a new key as a current member.`;
  }
  if (/scopes do not permit/i.test(cgsMessage)) {
    return `${operation}: the API key ${ref} has no scope for ${oneOrMore(purpose, "this write", "at least one of these writes")}, so nothing was written${wholeRequest(purpose)}. Create a key with ${missing}.`;
  }
  if (/Role '.*' cannot perform/i.test(cgsMessage)) {
    return `${operation}: the member who created the API key ${ref} may not do ${oneOrMore(purpose, "this", "at least one of these writes")} in ${group} (a key never exceeds its member's current role, for example replacing another member's record needs admin), so nothing was written${wholeRequest(purpose)}.`;
  }
  return `${operation}: the Certified Group Service refused the write with the API key ${ref}: the key lacks ${missing}, or its member's role in ${group} does not allow ${oneOrMore(purpose, "this", "one of these writes")}. Nothing was written${wholeRequest(purpose)}.`;
}

/**
 * The credential for `cgs`: its API key, or a service-auth token from the context's client.
 * Throws when a session is needed and the context has no client.
 */
export function cgsRequestAuth(
  context: SDKContext,
  cgs: ResolvedCgsConfig,
  operation: string,
): CgsRequestAuth {
  if (cgs.auth?.kind === "apiKey") return apiKeyAuth(cgs.auth.key);
  if (context.client === undefined) {
    throw new Error(
      `${operation}: the context has no client, so there is no account to ask for a service-auth token. Pass \`client\` to createSDKContext, or give \`cgs\` an API key with \`auth: { kind: "apiKey", key }\`.`,
    );
  }
  return serviceAuth(context.client, cgs, operation);
}
