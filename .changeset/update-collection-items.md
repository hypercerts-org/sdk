---
"@hypercerts-org/sdk": minor
---

- `updateCollection` takes `items` to replace the whole list of items, in the given order (reorder, reweight, add and remove in one call). `null` removes the field and `[]` stores an empty list. The result has `items` when the call set them.
- An existing `{ uri }` without `weight` keeps the weight the Collection stores for it, `weight: null` removes it and a string sets it. A record listed more than once is matched by occurrence. A new item has no weight unless you set one.
- Fails with `InvalidSwap`, writing nothing, if another writer re-pins or removes an item that kept its stored CID while the call runs.
- `updateProject` still throws `TypeError` for `items`; the message now points to `updateCollection` to replace every item of a Project.
