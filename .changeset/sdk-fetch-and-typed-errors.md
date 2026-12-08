---
"@hypercerts-org/sdk": minor
---

Add optional `fetch` option to `createSDKContext` (wired to cross-PDS record lookups, the default DID resolver, and CGS requests for SSRF protection and custom timeouts), re-export all `WriteError` subclasses from the root `@hypercerts-org/sdk` entry point, and add typed pre-write error classes (`ServiceAuthError`, `PermissionError`, `RecordResolutionError`).

`RecordResolutionError` covers every read made before a write: a referenced record, its owner's PDS, the repository's latest commit, and whether a chosen record key is free. These failures no longer throw a plain `Error`. Only `reason: "unavailable"` is worth retrying. A refusal that will repeat (HTTP 401/403 and other non-retryable 4xx, a protocol or port the application's `fetch` refuses with a 4xx, a tombstoned DID answering 410) is `"invalid"` or `"not_found"`. A failed DNS lookup is `"unavailable"`, although the fetch library reports it as a 400. A private address an SSRF-safe `fetch` blocks carries no status and is `"unavailable"`, like a network error.
