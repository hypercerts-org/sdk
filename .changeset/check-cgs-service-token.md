---
"@hypercerts-org/sdk": patch
---

Check the issuer, audience and method of each service-auth token before sending it to the Certified Group Service. Malformed or mismatched tokens now raise `ServiceAuthError` before the request leaves the SDK.
