import type { DidString } from "@atproto/lex";
import {
  createDidResolver,
  DidCacheMemory,
  DidError,
  extractPdsUrl,
  isAtprotoDid,
} from "@atproto-labs/did-resolver";
import type { DidDocumentResolver, SDKContext } from "../context.js";
import { RecordResolutionError, type RecordResolutionReason } from "../errors.js";
import { describeError, property } from "./describe.js";
import { innermostStatus, resolutionReason } from "./resolution.js";

/**
 * Invokes `customFetch` (bound to `globalThis`) or calls `globalThis.fetch(...)` as a method call
 * so browser `Window.prototype.fetch` never throws `Illegal invocation` and test stubs replacing
 * `globalThis.fetch` after context creation still take effect.
 */
export function invokeFetch(
  customFetch: typeof globalThis.fetch | undefined,
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
): ReturnType<typeof globalThis.fetch> {
  return customFetch ? customFetch.call(globalThis, input, init) : globalThis.fetch(input, init);
}

/**
 * The resolver a context uses when the application does not supply one: `did:plc` from
 * plc.directory and `did:web` from the domain, with its own in-memory cache and one shared lookup
 * for concurrent requests for the same DID.
 *
 * Each context gets its own, so documents are shared by the calls of one context only.
 */
export function createDefaultDidResolver(
  customFetch?: typeof globalThis.fetch,
): DidDocumentResolver {
  return createDidResolver({
    didCache: new DidCacheMemory(),
    fetch: (input, init) => invokeFetch(customFetch, input, init),
  });
}

const INVALID_DID_CODES: ReadonlySet<string> = new Set([
  "did-document-id-mismatch",
  "did-document-format-error",
  "did-invalid",
  "did-method-invalid",
  "did-web-http-not-allowed",
]);

function classifyDidError(error: unknown): RecordResolutionReason {
  const code = property(error, "code");
  if (typeof code === "string" && INVALID_DID_CODES.has(code)) return "invalid";
  // plc.directory answers 410 Gone for a tombstoned did:plc. A custom resolver may report the status
  // as `statusCode` or only on a wrapped `cause`, so read it the way resolutionReason does.
  const status = innermostStatus(error);
  if (status === 404 || status === 410) return "not_found";
  return resolutionReason(error);
}

/**
 * Finds the PDS that hosts `did`'s repository from its DID document.
 *
 * Supports `did:plc` and `did:web`, the methods atproto allows, and asks
 * `context.didResolver` for the document, so repeated lookups are as cached as that resolver is.
 *
 * Throws RecordResolutionError when the DID method is not supported, the document cannot be fetched
 * or is invalid, or it lists no atproto PDS.
 */
export async function resolvePds(context: SDKContext, did: DidString): Promise<URL> {
  if (!isAtprotoDid(did)) {
    throw new RecordResolutionError(
      `cannot resolve the PDS of ${did}: only did:plc and did:web are supported.`,
      { target: did, reason: "invalid" },
    );
  }
  let resolved: Awaited<ReturnType<DidDocumentResolver["resolve"]>>;
  try {
    // An IdentityResolver (oauthClient.identityResolver) wraps the document; a DidResolver
    // returns it as is.
    resolved = await context.didResolver.resolve(did);
  } catch (error) {
    throw new RecordResolutionError(
      `cannot resolve the PDS of ${did}: ${describeDidError(error)}.`,
      { target: did, reason: classifyDidError(error) },
      { cause: error },
    );
  }
  try {
    return extractPdsUrl("didDoc" in resolved ? resolved.didDoc : resolved);
  } catch (error) {
    throw new RecordResolutionError(
      `cannot resolve the PDS of ${did}: ${describeDidError(error)}.`,
      { target: did, reason: "invalid" },
      { cause: error },
    );
  }
}

// The resolver's errors for an HTTP failure have an empty message and carry the reason in `code`
// and `status` (for example "did-fetch-error", 404).
function describeDidError(error: unknown): string {
  const message = describeError(error);
  if (message !== "" || !(error instanceof DidError)) return message;
  return `${error.code} (HTTP ${error.status})`;
}
