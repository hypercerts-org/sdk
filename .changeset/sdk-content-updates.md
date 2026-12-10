---
"@hypercerts-org/sdk": minor
---

- Add `updateActivity` (`@hypercerts-org/sdk/activity`), `updateProject` (`@hypercerts-org/sdk/project`) and `updateAttachment` (`@hypercerts-org/sdk/context`). Omitted fields keep their value; `null` clears an optional field.
- Each takes the record as `{ activity | project | attachment: { uri, cid? } }`. With `cid`, the call fails unless the record still has it (`InvalidSwap`). Without it, the call fails if the record changed since it was read.
- `updateProject` replaces its Activity items with `activities` and keeps all other items. An entry `{ activity: { uri } }` without `weight` keeps the weight that Activity has in the Project; `weight: null` removes it, and a new Activity has none. An Activity listed more than once is matched by occurrence. `activities: []` stores `items: []`.
- `updateProject` throws `TypeError` for `type`, for `items` and for a Collection whose `type` is not `"project"`.
- `updateAttachment` keeps stored files with `{ blobCid }` in `content`. A `{ blobCid }` that is gone when the call re-reads the record after the uploads fails with `InvalidSwap`.
- `updateCollection` returns `description` when it is set to `{ uri }`.
- `DeleteRecord` is renamed to `RecordTarget`; it is the `{ uri, cid? }` target of every update and delete.
- `CollectionTarget` is removed from `@hypercerts-org/sdk/collection`; use `RecordTarget`.
- Every `update*` function, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection` and `addActivityToProject` removes the record's `signatures`, as they no longer match the new content.
- A `Blob` or `File` with an empty `type` throws `TypeError` in every `create*` and `update*` function that takes a file. Before, the upload failed later.
- The `usedTags` of a CEL `workScope` allows at most 100 entries; more throws `TypeError` before any request.
- Updates to an organization through CGS that also create records no longer read the repository's latest commit, so an unreadable commit no longer blocks them.
