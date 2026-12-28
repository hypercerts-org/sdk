---
"@hypercerts-org/sdk": minor
---

- Add `InvalidInputError`, thrown when an operation refuses the data passed to it, so an application can tell its user from a bug. It extends `TypeError`, so `instanceof TypeError` still catches it, but its `name` is `"InvalidInputError"`. A context or `signer` that is not set up for the call still throws a plain `TypeError`.
