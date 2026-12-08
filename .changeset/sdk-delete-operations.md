---
"@hypercerts-org/sdk": minor
---

- Add `deleteActivity` (`/activity`), `deleteProject` and `deleteCollection` (`/project`, `/collection`), `deleteBadgeAward` (`/badge`) and `deleteAttachment` (`/context`). Each takes `{ uri, cid? }` and returns `void`.
- An optional `cid` makes the PDS delete the record only if it still has that CID; otherwise the call fails with `WriteRejectedError` (`InvalidSwap`).
- A record that is already gone counts as deleted, also through CGS, so calling again after `WriteOutcomeUnknownError` is safe.
- `deleteProject` throws `TypeError` for a Collection whose `type` is not `"project"`; use `deleteCollection` for any Collection.
