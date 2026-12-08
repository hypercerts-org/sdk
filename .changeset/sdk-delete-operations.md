---
"@hypercerts-org/sdk": minor
---

- Add `deleteActivity` (`@hypercerts-org/sdk/activity`), `deleteProject` (`@hypercerts-org/sdk/project`), `deleteCollection` (`@hypercerts-org/sdk/collection`), `deleteBadgeAward` (`@hypercerts-org/sdk/badge`) and `deleteAttachment` (`@hypercerts-org/sdk/context`).
- Each takes the record under its own key and returns `void`: `deleteActivity(context, { activity: { uri, cid? } })`, and likewise `project`, `collection`, `award` and `attachment`. Pass `{ uri, cid }`, not the whole result of the create function.
- An optional `cid` makes the PDS delete the record only if it still has that CID; otherwise the call fails with `WriteRejectedError` (`InvalidSwap`).
- A record that is already gone counts as deleted, also through CGS, so calling again after `WriteOutcomeUnknownError` is safe.
- `deleteProject` throws `TypeError` for a Collection whose `type` is not `"project"`; use `deleteCollection` for any Collection.
