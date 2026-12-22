// Sends one XRPC request to the Certified Group Service (CGS) with the credential for that
// request. Shared by the record writes in cgs-target and the membership helpers in ../group, so
// both use the same `context.fetch` hook and never duplicate the request plumbing.
import {
  Client,
  type Procedure,
  type Query,
  type XrpcOptions,
  type XrpcResponseBody,
} from "@atproto/lex";
import type { ResolvedCgsConfig, SDKContext } from "../context.js";
import { invokeFetch } from "./resolve-pds.js";

/** The headers one CGS request carries: a Bearer service-auth token or the group's API key. */
export interface CgsCredential {
  readonly headers: Record<string, string>;
}

/**
 * Posts one request to CGS for `method`, authenticated with `credential`. `credential` must be
 * freshly obtained for this request (`method.nsid`); `options` carries the method's params and
 * body, including `repo` on the querystring and, for procedures, in the body.
 */
export async function postCgs<const M extends Query | Procedure>(
  context: SDKContext,
  cgs: ResolvedCgsConfig,
  credential: CgsCredential,
  method: M,
  options: XrpcOptions<M>,
): Promise<XrpcResponseBody<M>> {
  const client = new Client({
    fetchHandler: (path, init) => {
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(credential.headers)) headers.set(name, value);
      return invokeFetch(context.fetch, `${cgs.url}${path}`, { ...init, headers });
    },
  });
  return (await client.xrpc(method, options)).body;
}
