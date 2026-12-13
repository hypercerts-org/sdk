---
"@hypercerts-org/sdk": minor
---

- `addActivityToCollection` and `addActivityToProject` take `collection` / `project` as `{ uri, cid? }` and fail with `InvalidSwap` if the record no longer has that `cid`.
- `updateProject` `activities` keeps the stored CID and item fields of an Activity the Project already lists, and its weight unless the entry sets or clears it, as `updateCollection` `items` does. It is not read again, so a deleted one can be kept; `InvalidSwap` if another writer re-pins or removes it meanwhile.
- `updateCollection` `items` and `updateProject` `activities` keep fields the SDK does not know on a stored item that an entry matches.
- `createProject` throws `TypeError` for `activities: []`. Omit `activities` for the default Activity.
- A Collection that stops being a Project while `updateProject` or `addActivityToProject` runs fails with `InvalidSwap`, not `TypeError`.
- `createActivity`, `createCollection` and `createProject` results have `description` for a `{ uri }` description.
- `addCollectionItems`, `addActivityToCollection` and `addActivityToProject` say calling again is safe after `WriteOutcomeUnknownError` when every entry is an existing `{ uri }` and `deduplicate` is on.
- Messages name the input as `input.<field>.uri` in the add and delete functions and in `updateProject`, and a stale `cid` points at `input.<field>.cid`.
- A full Collection and a `{ uri }` that cannot be read say what to do.
