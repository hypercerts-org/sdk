---
"@hypercerts-org/sdk": minor
---

- Add `createFundingReceipt` for `org.hypercerts.funding.receipt` records with text, DID or strong-reference parties, gross and net amounts, and a pinned `for` reference.
- Add `updateFundingReceipt` to change a receipt in place under the same URI, including adding the final net amount after payout and renewing its signature.
- Add `deleteFundingReceipt` for personal and organization repositories, including `{ repo }` writes through CGS.
