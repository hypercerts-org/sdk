---
"@hypercerts-org/sdk": minor
---

Add optional `fetch` option to `createSDKContext` (wired to cross-PDS record lookups, the default DID resolver, and CGS requests for SSRF protection and custom timeouts), re-export all `WriteError` subclasses from the root `@hypercerts-org/sdk` entry point, and add typed pre-write error classes (`ServiceAuthError`, `PermissionError`, `RecordResolutionError`).
