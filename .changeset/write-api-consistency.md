---
"@hypercerts-org/sdk": minor
---

- `addActivityToCollection` and `addActivityToProject` take `collection` / `project` as `{ uri, cid? }` and fail with `InvalidSwap` if the record no longer has that `cid`.
- Their result has `added` and `skipped` as `1 | 0` counts, like `addCollectionItems`, instead of `skipped: boolean`. When upgrading, compare `result.skipped === 1` instead of `=== true`.
- `updateProject` `activities` keeps the CID, weight and other item fields stored for an Activity the Project already lists, as `updateCollection` `items` does. The Activity is not read again, so one that was deleted can be kept. `InvalidSwap` if another writer re-pins or removes it meanwhile.
- `updateCollection` `items` and `updateProject` `activities` keep fields the SDK does not know on a stored item that an entry matches; new items have only an identifier and a weight.
- `createProject` throws `TypeError` for `activities: []`. Omit `activities` for the default Activity.
- A Collection that stops being a Project while `updateProject` or `addActivityToProject` runs fails with `InvalidSwap`, not `TypeError`.
- `createActivity`, `createCollection` and `createProject` results have `description` for a `{ uri }` description.
- `addCollectionItems`, `addActivityToCollection` and `addActivityToProject` say calling again is safe after `WriteOutcomeUnknownError` when every entry is an existing `{ uri }` and `deduplicate` is on.
- Messages name the input as `input.<field>.uri` in the add and delete functions and in `updateProject`; a stale `cid` points at `input.<field>.cid`; a full Collection and an unreadable `{ uri }` say what to do.
