import { RecordResolutionError, type RecordResolutionReason } from "../errors.js";
import { isRecordNotFound, property } from "./describe.js";

// HTTP statuses that may succeed on retry: the set @atproto/lex uses for `shouldRetry()`.
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
  408, 425, 429, 500, 502, 503, 504, 522, 524,
]);

// The error and its `cause` chain, outermost first, to the depth the status and code checks below
// look at.
function* causeChain(error: unknown): Generator<object> {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
    yield current;
    current = property(current, "cause");
  }
}

// The HTTP status of the innermost error in the `cause` chain that has one. Fetch wrappers carry the
// status that matters deepest: the XRPC client wraps a fetch failure without a status, and the DID
// resolver reports any failed request as 400 while its cause holds the real one (502 for a refused
// connection, 400 for a protocol or port an SSRF-safe fetch blocked).
export function innermostStatus(error: unknown): number | undefined {
  let status: number | undefined;
  for (const current of causeChain(error)) {
    const value = property(current, "statusCode") ?? property(current, "status");
    if (typeof value === "number") status = value;
  }
  return status;
}

// Node's codes for a hostname that did not resolve (ENOTFOUND) or a resolver that did not answer
// (EAI_AGAIN). @atproto-labs/fetch turns ENOTFOUND into a synthetic 400 "Invalid hostname", which
// the status check would read as a request that will never succeed. A DNS failure can clear up, so
// it is checked first.
const DNS_FAILURE_CODES: ReadonlySet<string> = new Set(["ENOTFOUND", "EAI_AGAIN"]);

function hasDnsFailure(error: unknown): boolean {
  for (const current of causeChain(error)) {
    const code = property(current, "code");
    if (typeof code === "string" && DNS_FAILURE_CODES.has(code)) return true;
  }
  return false;
}

/**
 * Why a read made before a write failed:
 * - a RecordResolutionError keeps its own reason;
 * - "the record does not exist" is `"not_found"`;
 * - a response that fails its schema, and a request the PDS or the fetch refused for good (a 4xx
 *   other than 408, 425 or 429), are `"invalid"`: retrying will not help;
 * - anything else (network errors, timeouts, 5xx, rate limits) is `"unavailable"`. That includes:
 *   - a failed DNS lookup: the fetch library reports it as a 400, but it can clear up;
 *   - a private address an SSRF-safe fetch blocked: it carries no status, so it looks like a
 *     network error, and matching the fetch library's message text would break silently when it
 *     changes.
 */
export function resolutionReason(error: unknown): RecordResolutionReason {
  if (error instanceof RecordResolutionError) return error.reason;
  if (isRecordNotFound(error)) return "not_found";
  if (property(error, "name") === "XrpcResponseValidationError") return "invalid";
  if (hasDnsFailure(error)) return "unavailable";
  const status = innermostStatus(error);
  if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_STATUSES.has(status)) {
    return "invalid";
  }
  return "unavailable";
}

/**
 * The error to throw when a read made before a write failed. A RecordResolutionError keeps its
 * `target` and `reason` (a DID that could not be resolved stays the target, not the record URI
 * being read); any other failure is classified by {@link resolutionReason} against `target`.
 */
export function resolutionFailure(
  message: string,
  error: unknown,
  target: string,
): RecordResolutionError {
  const details =
    error instanceof RecordResolutionError
      ? { target: error.target, reason: error.reason }
      : { target, reason: resolutionReason(error) };
  return new RecordResolutionError(message, details, { cause: error });
}

/**
 * Adds to a failed read of a record the input points at the input that holds its URI (`field`) and
 * what to do, by `reason`. Other errors pass through. A read made for several inputs is shared, so
 * each input adds its own field to its copy of the error.
 *
 * `use` says what the caller can do about a URI that does not resolve: a record the input may leave
 * out (`"optional"`, for example an item) or one it must name (`"required"`, the record to change).
 */
export function locateRead(error: unknown, field: string, use: "optional" | "required"): unknown {
  if (!(error instanceof RecordResolutionError)) return error;
  return new RecordResolutionError(
    `${error.message} It was passed in ${field}. ${readAdvice(error.reason, use)}`,
    { target: error.target, reason: error.reason },
    { cause: error.cause },
  );
}

function readAdvice(reason: RecordResolutionReason, use: "optional" | "required"): string {
  const orLeaveOut = use === "optional" ? ", or remove it from the input" : "";
  switch (reason) {
    case "unavailable":
      return "Call again.";
    case "invalid":
      return `Retrying will not help: the PDS refused the read or answered with something the SDK cannot use. Check the record${orLeaveOut}.`;
    case "not_found":
      return use === "optional"
        ? "Fix the URI there, or remove it from the input."
        : "Check the URI.";
  }
}
