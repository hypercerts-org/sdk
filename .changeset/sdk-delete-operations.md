---
"@hypercerts-org/sdk": minor
---

Add delete operations across domains (`deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`, `deleteAttachment`) with optional `cid` compare-and-swap guards and idempotent personal/CGS deletion, sharing the `deleteOwnRecord` core with social undo actions.
