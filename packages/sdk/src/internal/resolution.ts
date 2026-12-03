import { RecordResolutionError, type RecordResolutionReason } from "../errors.js";
import { isRecordNotFound, property } from "./describe.js";

// HTTP statuses that may succeed on retry: the set @atproto/lex uses for `shouldRetry()`.
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
  408, 425, 429, 500, 502, 503, 504, 522, 524,
]);

// The HTTP status of the innermost error in the `cause` chain that has one. Fetch wrappers carry the
// status that matters deepest: the XRPC client wraps a fetch failure without a status, and the DID
// resolver reports any failed request as 400 while its cause holds the real one (502 for a refused
// connection, 400 or 403 for an address an SSRF-safe fetch blocked).
function innermostStatus(error: unknown): number | undefined {
  let status: number | undefined;
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
    const value = property(current, "statusCode") ?? property(current, "status");
    if (typeof value === "number") status = value;
    current = property(current, "cause");
  }
  return status;
}

/**
 * Why a read made before a write failed:
 * - a RecordResolutionError keeps its own reason;
 * - "the record does not exist" is `"not_found"`;
 * - a response that fails its schema, and a request the PDS or the fetch refused for good (a 4xx
 *   other than 408, 425 or 429, or an address an SSRF-safe fetch blocked), are `"invalid"`:
 *   retrying will not help;
 * - anything else (network errors, timeouts, 5xx, rate limits) is `"unavailable"`.
 */
export function resolutionReason(error: unknown): RecordResolutionReason {
  if (error instanceof RecordResolutionError) return error.reason;
  if (isRecordNotFound(error)) return "not_found";
  if (property(error, "name") === "XrpcResponseValidationError") return "invalid";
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
